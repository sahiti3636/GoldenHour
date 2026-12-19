import { Duration, Stack } from 'aws-cdk-lib';
import {
  Dashboard,
  GraphWidget,
  LogQueryVisualizationType,
  LogQueryWidget,
  Metric,
  TextWidget,
  type IMetric,
} from 'aws-cdk-lib/aws-cloudwatch';
import type { IFunction } from 'aws-cdk-lib/aws-lambda';

/**
 * One CloudWatch dashboard per deployment ("GoldenHour-main", "GoldenHour-dev", "GoldenHour-sandbox").
 * CloudWatch gives 3 dashboards of up to 50 metrics each free per account; this one uses 34.
 * Nothing here sends alerts or costs per hour. The log table reads the Lambdas' own logs, which hold
 * no names or email addresses.
 */
export type Watched = {
  stack: Stack;
  name: string;
  lambdas: Record<string, IFunction>;
  apiId: string;
  userPoolId: string;
  userPoolClientId: string;
  reminderGroup: string;
};

const period = Duration.minutes(5);
const sum = (namespace: string, metricName: string, dimensionsMap: Record<string, string>, label: string) =>
  new Metric({ namespace, metricName, dimensionsMap, statistic: 'Sum', period, label });

export function addDashboard(w: Watched) {
  const fns = Object.entries(w.lambdas);
  const each = (f: (fn: IFunction) => Metric) => fns.map(([label, fn]) => f(fn).with({ label, period }));
  const graph = (title: string, left: IMetric[], width = 12) => new GraphWidget({ title, left, width, height: 6 });

  const d = new Dashboard(w.stack, 'Dashboard', { dashboardName: w.name, defaultInterval: Duration.days(1) });
  d.addWidgets(
    new TextWidget({
      width: 24,
      height: 2,
      markdown:
        `# GoldenHour: ${w.name.replace('GoldenHour-', '')}\n` +
        'Errors should stay at 0. Bounces and complaints should stay near 0: AWS may pause email if they rise.',
    }),
  );
  d.addWidgets(
    graph('Lambda errors (should be 0)', each((fn) => fn.metricErrors({ statistic: 'Sum' }))),
    graph('Lambda calls', each((fn) => fn.metricInvocations({ statistic: 'Sum' }))),
  );
  d.addWidgets(
    graph('Lambda time, slowest 5% (ms)', each((fn) => fn.metricDuration({ statistic: 'p95' }))),
    graph('App requests (AppSync)', [
      sum('AWS/AppSync', '4XXError', { GraphQLAPIId: w.apiId }, 'Refused (4xx)'),
      sum('AWS/AppSync', '5XXError', { GraphQLAPIId: w.apiId }, 'Failed (5xx)'),
      new Metric({ namespace: 'AWS/AppSync', metricName: 'Latency', dimensionsMap: { GraphQLAPIId: w.apiId }, statistic: 'p95', period, label: 'Time, slowest 5% (ms)' }),
    ]),
  );
  const pool = { UserPool: w.userPoolId, UserPoolClient: w.userPoolClientId };
  d.addWidgets(
    graph(
      'Emails (whole account)',
      ['Send', 'Delivery', 'Bounce', 'Complaint'].map((m) => sum('AWS/SES', m, {}, m)),
      8,
    ),
    graph('Sign-ins', [sum('AWS/Cognito', 'SignInSuccesses', pool, 'Signed in'), sum('AWS/Cognito', 'SignUpSuccesses', pool, 'New accounts')], 8),
    graph(
      'Scheduled runs',
      [
        sum('AWS/Scheduler', 'InvocationAttemptCount', { ScheduleGroup: 'default' }, 'Nightly sun times'),
        sum('AWS/Scheduler', 'TargetErrorCount', { ScheduleGroup: 'default' }, 'Nightly failed'),
        sum('AWS/Scheduler', 'InvocationAttemptCount', { ScheduleGroup: w.reminderGroup }, 'Leave reminders'),
        sum('AWS/Scheduler', 'TargetErrorCount', { ScheduleGroup: w.reminderGroup }, 'Reminders failed'),
      ],
      8,
    ),
  );
  // Sun checks: what people saw at a bench against the prediction. Read from the plan Lambda's own
  // log lines ({"event":"sun-check","result":…}), so no extra metrics.
  d.addWidgets(
    new LogQueryWidget({
      title: 'Sun checks against the prediction (counts)',
      width: 12,
      height: 6,
      logGroupNames: [`/aws/lambda/${w.lambdas.plan.functionName}`],
      view: LogQueryVisualizationType.BAR,
      queryLines: ['filter event = "sun-check"', 'stats count(*) as checks by result'],
    }),
    new LogQueryWidget({
      title: 'Sun checks by prediction source (counts)',
      width: 12,
      height: 6,
      logGroupNames: [`/aws/lambda/${w.lambdas.plan.functionName}`],
      view: LogQueryVisualizationType.TABLE,
      queryLines: ['filter event = "sun-check"', 'stats count(*) as checks by source, result', 'sort source, result'],
    }),
  );
  d.addWidgets(
    new LogQueryWidget({
      title: 'Latest Lambda errors',
      width: 24,
      height: 6,
      logGroupNames: fns.map(([, fn]) => `/aws/lambda/${fn.functionName}`),
      view: LogQueryVisualizationType.TABLE,
      queryLines: [
        'fields @timestamp, @log, @message',
        'filter @message like /"event":"error"/ or @message like /ERROR/ or @message like /Task timed out/',
        'sort @timestamp desc',
        'limit 20',
      ],
    }),
  );
  return d;
}
