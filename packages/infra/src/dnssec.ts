import {
  aws_cloudwatch as cloudwatch,
  aws_cloudwatch_actions as actions,
  aws_kms as kms,
  aws_route53 as route53,
  aws_sns as sns,
  Duration,
  RemovalPolicy,
} from "aws-cdk-lib";
import { Construct } from "constructs";

interface Props {
  hostedZone: route53.IHostedZone;
}

// Route 53 requires the signing key in us-east-1 and publishes DNSSEC metrics only there, so
// signing is managed from this region even though the hosted zone belongs to TasanStack.
// https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/dns-configuring-dnssec-enable-signing.html
export class Dnssec extends Construct {
  alarmTopic: sns.ITopic;

  constructor(scope: Construct, id: string, { hostedZone }: Props) {
    super(scope, id);

    const key = new kms.Key(this, "KeySigningKey", {
      alias: "tasan-app-dnssec",
      description: "Signs the tasan.app hosted zone's DNSSEC key-signing key",
      keySpec: kms.KeySpec.ECC_NIST_P256,
      keyUsage: kms.KeyUsage.SIGN_VERIFY,
      // Losing the key while the parent zone still publishes its DS record would make the domain
      // unresolvable for validating resolvers, so it must outlive the stack.
      removalPolicy: RemovalPolicy.RETAIN,
    });

    // Also grants Route 53 use of the key for this hosted zone only.
    const keySigningKey = new route53.KeySigningKey(this, "TasanAppKsk", {
      hostedZone,
      kmsKey: key,
      keySigningKeyName: "TasanAppKsk",
    });

    // The registrar publishes the parent DS record separately. Remove it and wait for its
    // TTL before disabling signing or changing the active key without a rollover.
    const signing = new route53.CfnDNSSEC(this, "Signing", {
      hostedZoneId: hostedZone.hostedZoneId,
    });
    signing.node.addDependency(keySigningKey);

    // Subscribe to the topic outside CDK so that no address is committed to the repository.
    const topic = new sns.Topic(this, "AlarmTopic", {
      displayName: "Tasan.app DNSSEC alarms",
    });
    const topicAction = new actions.SnsAction(topic);

    // A signing failure isn't visible to users until the existing signatures expire, after which
    // validating resolvers can't resolve the domain at all.
    const alarm = (id: string, metricName: string, description: string) => {
      const created = new cloudwatch.Alarm(this, id, {
        alarmDescription: description,
        metric: new cloudwatch.Metric({
          namespace: "AWS/Route53",
          metricName,
          dimensionsMap: { HostedZoneId: hostedZone.hostedZoneId },
          statistic: cloudwatch.Stats.SUM,
          // Route 53 publishes one sample every four hours for each of these metrics.
          period: Duration.hours(4),
        }),
        threshold: 1,
        comparisonOperator:
          cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        evaluationPeriods: 1,
        // A missing report is not evidence that signing has recovered.
        treatMissingData: cloudwatch.TreatMissingData.IGNORE,
      });
      created.addAlarmAction(topicAction);
      created.addOkAction(topicAction);
    };

    alarm(
      "InternalFailureAlarm",
      "DNSSECInternalFailure",
      "Route 53 can't sign the tasan.app hosted zone. Check the zone's DNSSEC status in Route 53 and resolve the reported problem before the existing signatures expire.",
    );
    alarm(
      "KeySigningKeysNeedingActionAlarm",
      "DNSSECKeySigningKeysNeedingAction",
      "A tasan.app key-signing key needs action, usually because its KMS key was disabled, deleted, or its key policy no longer allows Route 53. Restore the key or its policy in us-east-1.",
    );

    this.alarmTopic = topic;
  }
}
