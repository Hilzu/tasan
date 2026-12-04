import assert from "node:assert/strict";
import { test } from "node:test";

import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";

import { CertificateStack } from "./certificate-stack.js";

const hostedZoneID = "Z09321561V60KK8BTT64E";
const template = Template.fromStack(
  new CertificateStack(new App(), "CertificateStack", {
    env: { account: "412381763181", region: "us-east-1" },
  }),
);

interface Statement {
  Principal: Record<string, unknown>;
  Action: string | string[];
  Condition?: Record<string, Record<string, unknown>>;
}

const keyID = template.getResourceId("AWS::KMS::Key");
const [key] = Object.values(
  template.findResources("AWS::KMS::Key") as Record<
    string,
    {
      Properties: {
        KeySpec: string;
        KeyUsage: string;
        KeyPolicy: { Statement: Statement[] };
      };
      DeletionPolicy?: string;
    }
  >,
);

await test("the key meets Route 53's DNSSEC requirements and survives stack deletion", () => {
  assert.equal(key.Properties.KeySpec, "ECC_NIST_P256");
  assert.equal(key.Properties.KeyUsage, "SIGN_VERIFY");
  assert.equal(key.DeletionPolicy, "Retain");
});

await test("Route 53 can sign only for the app's hosted zone", () => {
  const route53Statements = key.Properties.KeyPolicy.Statement.filter((s) =>
    JSON.stringify(s.Principal).includes("dnssec-route53"),
  );
  assert.deepEqual(
    route53Statements.map(({ Action, Condition }) => ({ Action, Condition })),
    [
      {
        Action: ["kms:DescribeKey", "kms:GetPublicKey", "kms:Sign"],
        Condition: {
          ArnEquals: {
            "aws:SourceArn": {
              "Fn::Join": [
                "",
                [
                  "arn:",
                  { Ref: "AWS::Partition" },
                  `:route53:::hostedzone/${hostedZoneID}`,
                ],
              ],
            },
          },
        },
      },
      {
        Action: "kms:CreateGrant",
        Condition: { Bool: { "kms:GrantIsForAWSResource": true } },
      },
    ],
  );
});

await test("the hosted zone enables DNSSEC only after creating the active signing key", () => {
  const signingKeyID = template.getResourceId("AWS::Route53::KeySigningKey", {
    Properties: {
      HostedZoneId: hostedZoneID,
      Name: "TasanAppKsk",
      KeyManagementServiceArn: { "Fn::GetAtt": [keyID, "Arn"] },
      Status: "ACTIVE",
    },
  });
  template.hasResource("AWS::Route53::DNSSEC", {
    Properties: { HostedZoneId: hostedZoneID },
    DependsOn: Match.arrayWith([signingKeyID]),
  });
});

interface AlarmProperties {
  Namespace: string;
  MetricName: string;
  Dimensions: { Name: string; Value: string }[];
  Statistic: string;
  Period: number;
  EvaluationPeriods: number;
  Threshold: number;
  ComparisonOperator: string;
  TreatMissingData: string;
  AlarmActions: unknown[];
  OKActions: unknown[];
}

const topicID = template.getResourceId("AWS::SNS::Topic");
const alarms = new Map(
  Object.values(
    template.findResources("AWS::CloudWatch::Alarm") as Record<
      string,
      { Properties: AlarmProperties }
    >,
  ).map(({ Properties }) => [Properties.MetricName, Properties]),
);

await test("both of Route 53's DNSSEC failure metrics are alarmed", () => {
  assert.deepEqual([...alarms.keys()].sort(), [
    "DNSSECInternalFailure",
    "DNSSECKeySigningKeysNeedingAction",
  ]);
});

await test("alarms fire on the first report for the app's hosted zone", () => {
  for (const alarm of alarms.values()) {
    assert.equal(alarm.Namespace, "AWS/Route53");
    assert.deepEqual(alarm.Dimensions, [
      { Name: "HostedZoneId", Value: hostedZoneID },
    ]);
    assert.equal(alarm.Statistic, "Sum");
    assert.equal(alarm.Period, 4 * 60 * 60);
    assert.equal(alarm.EvaluationPeriods, 1);
    assert.equal(alarm.Threshold, 1);
    assert.equal(alarm.ComparisonOperator, "GreaterThanOrEqualToThreshold");
    assert.equal(alarm.TreatMissingData, "ignore");
  }
});

await test("alarm and recovery notifications go to the output alarm topic", () => {
  for (const alarm of alarms.values()) {
    assert.deepEqual(alarm.AlarmActions, [{ Ref: topicID }]);
    assert.deepEqual(alarm.OKActions, [{ Ref: topicID }]);
  }
  template.hasOutput("DnssecAlarmTopicArn", { Value: { Ref: topicID } });
});
