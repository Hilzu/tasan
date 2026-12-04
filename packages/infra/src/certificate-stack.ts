import {
  aws_certificatemanager as acm,
  aws_route53 as route53,
  CfnOutput,
  RemovalPolicy,
  Stack,
  type StackProps,
} from "aws-cdk-lib";
import type { Construct } from "constructs";

// CloudFront and Cognito custom domains require certificates in us-east-1.
export class CertificateStack extends Stack {
  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);

    // Certificate issuance uses the existing zone without a stack reference.
    const appHostedZone = route53.HostedZone.fromHostedZoneAttributes(
      this,
      "AppHostedZone",
      { hostedZoneId: "Z09321561V60KK8BTT64E", zoneName: "tasan.app" },
    );

    new route53.CaaAmazonRecord(this, "AppCaaRecord", {
      zone: appHostedZone,
    });

    const certificate = new acm.Certificate(this, "AppCertificate", {
      domainName: "tasan.app",
      subjectAlternativeNames: ["auth.tasan.app"],
      validation: acm.CertificateValidation.fromDns(appHostedZone),
    });
    certificate.applyRemovalPolicy(RemovalPolicy.RETAIN);

    new CfnOutput(this, "AppCertificateArn", {
      value: certificate.certificateArn,
    });
  }
}
