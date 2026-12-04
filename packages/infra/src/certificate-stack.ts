import {
  aws_certificatemanager as acm,
  aws_route53 as route53,
  CfnOutput,
  RemovalPolicy,
  Stack,
  type StackProps,
} from "aws-cdk-lib";
import type { Construct } from "constructs";

import { Dnssec } from "./dnssec.js";

// Holds the app domain's resources that AWS requires in us-east-1: the CloudFront and Cognito
// certificate and DNSSEC signing. Keep the stack ID; CloudFormation stacks can't be renamed.
export class CertificateStack extends Stack {
  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);

    // Certificate issuance and DNSSEC use the existing zone without a stack reference.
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

    const dnssec = new Dnssec(this, "Dnssec", { hostedZone: appHostedZone });
    new CfnOutput(this, "DnssecAlarmTopicArn", {
      value: dnssec.alarmTopic.topicArn,
    });
  }
}
