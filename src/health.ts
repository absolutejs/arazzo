/**
 * `@absolutejs/arazzo/health` — the health checks of Arazzo workflow
 * execution, for `@absolutejs/health`. Each check is described, so a status
 * page can import it. All of them are for the team.
 *
 *   const checker = createHealthChecker({
 *     checks: createArazzoHealthChecks(),
 *   });
 *
 * Nothing to wire: `executeArazzoWorkflow` records each call to the
 * adapter's `authorize`, `executeOperation` and `evaluateCriterion`, and
 * whether each step's success criteria held, keyed by workflow and step id.
 * A deny or approval-required answer doesn't count. Messages name workflow
 * and step ids only: never inputs, parameters or responses.
 */
import type {
  CheckResult,
  HealthCheckDefinition,
  HealthDescription,
  HealthStatus,
} from "@absolutejs/health";
import {
  arazzoCounts,
  arazzoHealthEvents,
  type ArazzoFailureKind,
  type ArazzoHealthEvent,
  type ArazzoHealthSeries,
} from "./healthLog";

export { clearArazzoHealthLog, type ArazzoHealthEvent } from "./healthLog";

export type ArazzoHealthCheckName =
  "arazzo_operations" | "arazzo_criteria" | "arazzo_authorization";

export type ArazzoHealthOptions = {
  /** Suggested status page heading, for checks you make public. */
  group?: string;
  /** The window failures are counted over. Default 15 min. */
  windowMs?: number;
  /** Failures in a row, with no success between, that fail a check. Default 3. */
  failAfter?: number;
  /** After the checks are created, how long a failing check passes (with
   *  `observed.wouldBe`). Default 2 min. */
  graceMs?: number;
  /** Leave out checks for parts the app doesn't use. */
  exclude?: readonly ArazzoHealthCheckName[];
  /** Per check: change its title, impact, audience, group or summary. */
  describe?: Partial<Record<ArazzoHealthCheckName, Partial<HealthDescription>>>;
  /** Clock, for tests. */
  now?: () => number;
};

const SOURCE = "@absolutejs/arazzo";
const MINUTE = 60_000;
const DEFAULT_WINDOW_MS = 15 * MINUTE;
const DEFAULT_GRACE_MS = 2 * MINUTE;
const DEFAULT_FAIL_AFTER = 3;
/* Half of them failing is broken, even when others get through. */
const BROKEN_SHARE = 0.5;
const ATTEMPTS_TO_JUDGE = 5;

/* Refused credentials or missing tables stop everything until fixed. */
const LASTING: readonly ArazzoHealthEvent["kind"][] = ["credentials", "schema"];
const REASONS: Partial<Record<ArazzoFailureKind, string>> = {
  invalid: ": it returns values it can't use",
  busy: ": it is rate limiting or out of capacity",
  conflict: ": writes keep colliding",
  credentials: ": it refuses the app's credentials",
  down: ": it can't be reached",
  full: ": it is out of space",
  permission: ": it refuses the app's role",
  readonly: ": it only accepts reads",
  rejected: ": it refuses the request",
  schema: ": its tables are missing or out of date",
  timeout: ": it doesn't answer in time",
};

const verdict = (
  status: HealthStatus,
  message: string,
  observed?: Record<string, unknown>,
): CheckResult => ({ message, status, ...(observed && { observed }) });

const failuresInRow = (events: readonly ArazzoHealthEvent[]) =>
  events.slice(events.findLastIndex((event) => event.ok) + 1);

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;
const times = (count: number) => plural(count, "time", "times");

const reason = (events: readonly ArazzoHealthEvent[]) => {
  const [first] = events;
  return first &&
    first.kind !== "success" &&
    events.every((event) => event.kind === first.kind)
    ? (REASONS[first.kind] ?? "")
    : "";
};

export const createArazzoHealthChecks = (
  options: ArazzoHealthOptions = {},
): HealthCheckDefinition[] => {
  const now = options.now ?? Date.now;
  const createdAt = now();
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
  const failAfter = options.failAfter ?? DEFAULT_FAIL_AFTER;
  const graceMs = options.graceMs ?? DEFAULT_GRACE_MS;
  const excluded = new Set(options.exclude ?? []);
  const inWindow = `in the last ${Math.round(windowMs / MINUTE)} min`;

  const graced = (result: CheckResult): CheckResult =>
    result.status !== "pass" && now() - createdAt < graceMs
      ? verdict("pass", `Starting: ${result.message}`, {
          ...result.observed,
          wouldBe: result.status,
        })
      : result;

  const checks: HealthCheckDefinition[] = [];
  const add = (
    name: ArazzoHealthCheckName,
    description: Omit<HealthDescription, "impact"> &
      Partial<Pick<HealthDescription, "impact">>,
    check: () => CheckResult | Promise<CheckResult>,
  ) => {
    if (excluded.has(name)) return;
    const audience =
      options.describe?.[name]?.audience ?? description.audience ?? "team";
    checks.push({
      check: async () => graced(await check()),
      describe: {
        impact: "degraded",
        ...(options.group && audience === "public" && { group: options.group }),
        ...description,
        ...options.describe?.[name],
        audience,
        source: SOURCE,
      },
      kind: "readiness",
      name,
    });
  };

  /* Each part is judged by itself, so one that always fails can't hide behind
   * the others. */
  const judge = (
    series: ArazzoHealthSeries,
    words: { failed: string; working: string },
    settings: { quiet?: ArazzoFailureKind; share?: number } = {},
  ) => {
    const since = now() - windowMs;
    const tolerated = settings.share ?? 0;
    const events = arazzoHealthEvents(series).filter(
      (event) => event.at >= since,
    );
    const byPart = Map.groupBy(events, (event) => event.key);
    const parts = [...byPart].map(([key, own]) => {
      const counts = arazzoCounts(series, key, since);
      return {
        counts,
        failures: own.filter((event) => !event.ok),
        key,
        row: failuresInRow(own),
        share: counts.failed / Math.max(1, counts.failed + counts.ok),
      };
    });
    const worst = parts.toSorted((a, b) => b.row.length - a.row.length);
    const observed = {
      failing: parts
        .filter((part) => part.failures.length > 0)
        .map((part) => part.key),
      failures: parts.reduce((sum, part) => sum + part.counts.failed, 0),
      failuresInRow: worst[0]?.row.length ?? 0,
      successes: parts.reduce((sum, part) => sum + part.counts.ok, 0),
      windowMs,
    };
    const stays = worst.find(({ row }) => {
      const last = row.at(-1);
      return last !== undefined && LASTING.includes(last.kind);
    });
    if (stays)
      return verdict(
        "fail",
        `${words.failed}${reason(stays.row.slice(-1))}`,
        observed,
      );
    const [longest] = worst;
    if (longest && longest.row.length >= failAfter)
      return verdict(
        "fail",
        `${words.failed} ${times(longest.row.length)} in a row${reason(longest.row)}`,
        observed,
      );
    const message = (part: (typeof parts)[number]) =>
      `${words.failed} ${times(part.counts.failed)} ${inWindow}${reason(part.failures)}`;
    const broken = parts.find(
      ({ counts, share }) =>
        counts.failed + counts.ok >= ATTEMPTS_TO_JUDGE && share >= BROKEN_SHARE,
    );
    if (broken) return verdict("fail", message(broken), observed);
    // A quiet kind only counts in a row or as a broken share: anyone can
    // send one forged request.
    const some = parts.find(
      ({ failures, share }) =>
        failures.some((event) => event.kind !== settings.quiet) &&
        share >= tolerated,
    );
    if (some) return verdict("warn", message(some), observed);
    return verdict("pass", words.working, observed);
  };

  const part = (
    name: ArazzoHealthCheckName,
    series: ArazzoHealthSeries,
    description: Omit<HealthDescription, "impact"> &
      Partial<Pick<HealthDescription, "impact">>,
    words: { failed: string; working: string },
    settings?: { quiet?: ArazzoFailureKind },
  ) =>
    add(name, { impact: "partial_outage", ...description }, () =>
      judge(series, words, settings),
    );

  part(
    "arazzo_operations",
    "operations",
    {
      summary:
        "The operations a workflow calls (through executeOperation) fail or time out, so those workflows stop at that step. A refused key fails at once.",
      title: "Arazzo operations",
    },
    {
      failed: "A workflow operation failed",
      working: "Workflow operations answer",
    },
  );

  // A step's criteria can fail as a normal outcome, so only a run of them,
  // or most attempts, counts.
  part(
    "arazzo_criteria",
    "criteria",
    {
      impact: "degraded",
      summary:
        "Operations answer, but not as their workflow's success criteria expect: the API changed, or the workflow is out of date. Also fails when evaluateCriterion throws.",
      title: "Arazzo success criteria",
    },
    {
      failed: "A step's success criteria failed",
      working: "Steps meet their success criteria",
    },
    { quiet: "rejected" },
  );

  part(
    "arazzo_authorization",
    "authorization",
    {
      summary:
        "The authorization adapter throws or gives no decision, so no step can run. A deny or approval-required answer doesn't count.",
      title: "Arazzo authorization",
    },
    {
      failed: "Authorizing a step failed",
      working: "Step authorization answers",
    },
  );

  return checks;
};
