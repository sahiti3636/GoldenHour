/**
 * The AWS calls both email Lambdas make: send an email (SES), look up a member's address (Cognito)
 * and read a group's members (DynamoDB). Addresses are looked up when sending and never stored or logged.
 */
import { AdminGetUserCommand, CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { Email, MemberImage } from './core.ts';

export const db = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
const ses = new SESv2Client({});
const cognito = new CognitoIdentityProviderClient({});

export const env = {
  sender: process.env.SENDER ?? '',
  pool: process.env.USER_POOL_ID ?? '',
  site: process.env.SITE_URL || undefined,
  group: process.env.GROUP_TABLE!,
  member: process.env.MEMBER_TABLE!,
  plan: process.env.PLAN_TABLE!,
  quota: process.env.QUOTA_TABLE!,
};

export async function send(to: string, e: Email) {
  await ses.send(
    new SendEmailCommand({
      FromEmailAddress: `GoldenHour <${env.sender}>`,
      Destination: { ToAddresses: [to] },
      Content: { Simple: { Subject: { Data: e.subject }, Body: { Text: { Data: e.text }, Html: { Data: e.html } } } },
    }),
  );
}

/** Addresses that can never receive mail (RFC 2606), such as test accounts: sending would only bounce. */
export const reserved = (email: string) => /@(.+\.)?(example\.(com|net|org)|[^@]+\.(test|example|invalid|localhost))$/i.test(email);

/** A member's verified email address from Cognito, or null. `owner` is "sub::username". */
export async function emailOf(owner: string): Promise<string | null> {
  const username = owner.split('::')[1];
  if (!username) return null;
  try {
    const u = await cognito.send(new AdminGetUserCommand({ UserPoolId: env.pool, Username: username }));
    const at = (n: string) => u.UserAttributes?.find((a) => a.Name === n)?.Value;
    const email = at('email');
    return email && at('email_verified') === 'true' && !reserved(email) ? email : null;
  } catch {
    return null;
  }
}

/** Every Member row that names this group. Filter with inGroup() before trusting them. */
export async function members(groupId: string): Promise<MemberImage[]> {
  const items: MemberImage[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const r = await db.send(
      new QueryCommand({
        TableName: env.member,
        IndexName: 'byGroup',
        KeyConditionExpression: 'groupId = :g',
        ExpressionAttributeValues: { ':g': groupId },
        ExclusiveStartKey: start,
      }),
    );
    items.push(...((r.Items ?? []) as MemberImage[]));
    start = r.LastEvaluatedKey;
  } while (start);
  return items;
}
