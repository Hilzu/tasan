import { test } from "node:test";

import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";

import { CertificateStack } from "./certificate-stack.js";
import { TasanStack } from "./tasan-stack.js";

function createStacks(app = new App()) {
  const account = "412381763181";
  const certificateStack = new CertificateStack(app, "CertificateStack", {
    env: { account, region: "us-east-1" },
    crossRegionReferences: true,
  });
  const tasanStack = new TasanStack(app, "TasanStack", {
    env: { account, region: "eu-central-1" },
    crossRegionReferences: true,
    certificate: certificateStack.certificate,
  });
  return { certificateStack, tasanStack };
}

function createTasanStack(app?: App) {
  return createStacks(app).tasanStack;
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

await test("certificate covers only used names and restricts issuance to Amazon", () => {
  const { certificateStack } = createStacks();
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
