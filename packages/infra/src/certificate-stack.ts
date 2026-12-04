import {
  aws_certificatemanager as acm,
  aws_route53 as route53,
  Stack,
  type StackProps,
} from "aws-cdk-lib";
import type { Construct } from "constructs";

// CloudFront and Cognito custom domains require certificates in us-east-1.
export class CertificateStack extends Stack {
  certificate: acm.ICertificate;

  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);

    // The zone is owned by TasanStack, which depends on this stack, so it is
    // imported by ID to avoid a dependency cycle.
    const appHostedZone = route53.HostedZone.fromHostedZoneAttributes(
      this,
      "AppHostedZone",
      { hostedZoneId: "Z09321561V60KK8BTT64E", zoneName: "tasan.app" },
    );

    new route53.CaaAmazonRecord(this, "AppCaaRecord", {
      zone: appHostedZone,
    });

    this.certificate = new acm.Certificate(this, "AppCertificate", {
      domainName: "tasan.app",
      subjectAlternativeNames: ["auth.tasan.app"],
      validation: acm.CertificateValidation.fromDns(appHostedZone),
    });
  }
}
