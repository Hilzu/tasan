import { test } from "node:test";

import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";

import { CertificateStack } from "./certificate-stack.js";
import { TasanStack } from "./tasan-stack.js";

const certificateArn =
  "arn:aws:acm:us-east-1:412381763181:certificate/1b29d847-154d-4114-b3bc-bf7814d7b24e";
const dnssecKeyArn =
  "arn:aws:kms:us-east-1:412381763181:key/afcced3a-6c66-4a63-a99e-2d653c0def45";

function createTasanStack(app = new App()) {
  return new TasanStack(app, "TasanStack", {
    env: { account: "412381763181", region: "eu-central-1" },
    crossRegionReferences: true,
    certificateArn,
    dnssecKeyArn,
  });
}

await test("table and index use on-demand billing across all replicas", () => {
  const stack = createTasanStack();
  Template.fromStack(stack).hasResourceProperties(
    "AWS::DynamoDB::GlobalTable",
    {
      BillingMode: "PAY_PER_REQUEST",
      GlobalSecondaryIndexes: Match.arrayWith([
        Match.objectLike({
          IndexName: "GSI-SK-PK",
        }),
      ]),
      Replicas: Match.arrayWith(
        ["ap-southeast-1", "us-east-2", "eu-central-1"].map((Region) =>
          Match.objectLike({ Region }),
        ),
      ),
    },
  );
});

await test("parameter sync IAM covers only the application parameter hierarchy", () => {
  const stack = createTasanStack(
    new App({ context: { "@aws-cdk/core:enablePartitionLiterals": true } }),
  );
  const template = Template.fromStack(stack);
  template.hasResourceProperties("AWS::IAM::Policy", {
    PolicyDocument: Match.objectLike({
      Statement: Match.arrayWith([
        Match.objectLike({
          Action: "ssm:GetParametersByPath",
          Resource: [
            "arn:aws:ssm:eu-central-1:412381763181:parameter/tasan-app",
            "arn:aws:ssm:eu-central-1:412381763181:parameter/tasan-app/*",
          ],
        }),
        Match.objectLike({
          Action: "ssm:PutParameter",
          Resource: [
            "arn:aws:ssm:ap-southeast-1:412381763181:parameter/tasan-app/*",
            "arn:aws:ssm:us-east-2:412381763181:parameter/tasan-app/*",
          ],
        }),
      ]),
    }),
  });
});

await test("app function can only read users from its own user pool", () => {
  const stack = createTasanStack();
  const template = Template.fromStack(stack);
  const [userPoolID] = Object.keys(
    template.findResources("AWS::Cognito::UserPool"),
  );
  template.hasResourceProperties("AWS::IAM::Policy", {
    PolicyDocument: Match.objectLike({
      Statement: Match.arrayWith([
        Match.objectLike({
          Action: "cognito-idp:AdminGetUser",
          Resource: { "Fn::GetAtt": [userPoolID, "Arn"] },
        }),
      ]),
    }),
  });
});

await test("app distribution only accepts TLS 1.3", () => {
  Template.fromStack(createTasanStack()).hasResourceProperties(
    "AWS::CloudFront::Distribution",
    {
      DistributionConfig: Match.objectLike({
        Aliases: ["tasan.app"],
        ViewerCertificate: Match.objectLike({
          MinimumProtocolVersion: "TLSv1.3_2025",
        }),
      }),
    },
  );
});

await test("the apex HTTPS record aliases the HTTP/3 CloudFront distribution", () => {
  const template = Template.fromStack(createTasanStack());
  const distributionID = template.getResourceId(
    "AWS::CloudFront::Distribution",
    {
      Properties: {
        DistributionConfig: {
          Aliases: ["tasan.app"],
          HttpVersion: "http2and3",
        },
      },
    },
  );
  const zoneID = template.getResourceId("AWS::Route53::HostedZone");

  template.hasResourceProperties("AWS::Route53::RecordSet", {
    Name: "tasan.app.",
    Type: "HTTPS",
    HostedZoneId: { Ref: zoneID },
    AliasTarget: { DNSName: { "Fn::GetAtt": [distributionID, "DomainName"] } },
  });
});

await test("the hosted zone enables DNSSEC only after creating the active signing key", () => {
  const template = Template.fromStack(createTasanStack());
  const zoneID = template.getResourceId("AWS::Route53::HostedZone");
  const signingKeyID = template.getResourceId("AWS::Route53::KeySigningKey", {
    Properties: {
      HostedZoneId: { Ref: zoneID },
      KeyManagementServiceArn: dnssecKeyArn,
      Status: "ACTIVE",
    },
  });

  template.hasResource("AWS::Route53::DNSSEC", {
    Properties: { HostedZoneId: { Ref: zoneID } },
    DependsOn: Match.arrayWith([signingKeyID]),
  });
});

await test("certificate covers only used names and restricts issuance to Amazon", () => {
  const certificateStack = new CertificateStack(new App(), "CertificateStack", {
    env: { account: "412381763181", region: "us-east-1" },
  });
  const template = Template.fromStack(certificateStack);
  template.hasResourceProperties("AWS::CertificateManager::Certificate", {
    DomainName: "tasan.app",
    SubjectAlternativeNames: ["auth.tasan.app"],
    ValidationMethod: "DNS",
    DomainValidationOptions: Match.arrayWith([
      { DomainName: "tasan.app", HostedZoneId: "Z09321561V60KK8BTT64E" },
    ]),
  });
  template.hasResourceProperties("AWS::Route53::RecordSet", {
    Type: "CAA",
    ResourceRecords: Match.arrayWith(['0 issue "amazon.com"']),
  });
});

await test("certificate replacement retains the previous certificate and outputs the new ARN", () => {
  const stack = new CertificateStack(new App(), "CertificateStack", {
    env: { account: "412381763181", region: "us-east-1" },
  });
  const template = Template.fromStack(stack);
  const [certificateID] = Object.keys(
    template.findResources("AWS::CertificateManager::Certificate"),
  );
  template.hasResource("AWS::CertificateManager::Certificate", {
    UpdateReplacePolicy: "Retain",
  });
  template.hasOutput("AppCertificateArn", { Value: { Ref: certificateID } });
});

await test("both custom domains use the pinned certificate ARN", () => {
  const template = Template.fromStack(createTasanStack());
  template.hasResourceProperties("AWS::Cognito::UserPoolDomain", {
    CustomDomainConfig: { CertificateArn: certificateArn },
  });
  template.hasResourceProperties("AWS::CloudFront::Distribution", {
    DistributionConfig: {
      ViewerCertificate: { AcmCertificateArn: certificateArn },
    },
  });
});

await test("app distribution sets HSTS for subdomains", () => {
  Template.fromStack(createTasanStack()).hasResourceProperties(
    "AWS::CloudFront::ResponseHeadersPolicy",
    {
      ResponseHeadersPolicyConfig: Match.objectLike({
        SecurityHeadersConfig: Match.objectLike({
          StrictTransportSecurity: Match.objectLike({
            AccessControlMaxAgeSec: 31536000,
            IncludeSubdomains: true,
          }),
        }),
      }),
    },
  );
});
