# @absolutejs/arazzo

Provider-neutral Arazzo **1.1** workflow discovery, validation, dependency
planning, and policy-aware execution for AI agents.

Arazzo is the OpenAPI Initiative standard for describing the sequence of API
calls needed to produce an outcome. This package lets an AbsoluteJS agent find
that map, validate it, turn explicit `dependsOn` declarations and implicit
`$steps.*.outputs.*` references into a deterministic plan, and execute each
operation through an adapter you control.

## Discovery and execution

```ts
import { discoverArazzo, executeArazzoWorkflow } from "@absolutejs/arazzo";

const document = await discoverArazzo(
  "https://api.example/.well-known/workflows.arazzo.yaml",
);

const result = await executeArazzoWorkflow(document, "provisionCustomer", {
  inputs: { email: "customer@example.com" },
  adapter: {
    authorize: async (resolvedAction) => agencyDecisionFor(resolvedAction),
    executeOperation: async (resolvedAction) =>
      openApiAdapter.execute(resolvedAction),
  },
});
```

## Policy boundary

Authorization receives the final resolved parameters and request body before
`executeOperation` can run. A denial or approval requirement stops execution
without producing an external effect. That makes the contract usable with
`@absolutejs/agency`, another policy engine, or a provider-specific approval
system without coupling Arazzo to any of them. Execution is default-deny when
no authorization adapter is supplied; trusted read-only callers must opt out
explicitly with `allowUnreviewed: true`.

## Expression safety

The built-in evaluator handles simple comparisons and regular expressions. An
`evaluateCriterion` adapter is required for JSONPath or XPath so the package
never silently guesses expression-version semantics. Nested workflows and
advanced control-flow or payload-replacement expansion are similarly rejected
before any effect at execution time; they remain available in the validated
document and plan for a specialized adapter.

## Remote discovery security

Remote discovery requires HTTPS outside localhost, rejects embedded URL
credentials and redirects, caps response size, enforces a timeout, validates
the media type, and parses JSON or YAML with bounded aliases.

## HTTP action projection

Applications that already own a typed HTTP action catalog can derive matching
one-step Arazzo workflows and OpenAPI operations with
`createArazzoHttpActionProjection`. The helper accepts one action list, rejects
duplicate identifiers and paths, carries the exact input/output JSON Schemas
into both documents, and can describe an OAuth 2.0 authorization-code boundary.
It does not execute or authorize the actions; the application's existing HTTP
handler remains the effect and policy boundary.

Specification: <https://spec.openapis.org/arazzo/latest.html>

## Health checks

`@absolutejs/arazzo/health` gives checks for `@absolutejs/health` (an
optional peer):

```ts
import { createHealthChecker } from "@absolutejs/health";
import { createArazzoHealthChecks } from "@absolutejs/arazzo/health";

const checker = createHealthChecker({ checks: createArazzoHealthChecks() });
```

| Check                  | Fails when                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------------ |
| `arazzo_operations`    | `executeOperation` keeps failing or timing out. A refused key fails at once.                                 |
| `arazzo_criteria`      | Steps keep missing their success criteria (three in a row, or most attempts), or `evaluateCriterion` throws. |
| `arazzo_authorization` | `authorize` keeps throwing or giving no decision. A deny or approval-required answer doesn't count.          |

`executeArazzoWorkflow` records each call by workflow and step id; nothing to
wire. Messages never carry inputs, parameters or responses. Options:
`windowMs` (15 min), `failAfter` (3), `graceMs` (2 min), `exclude`,
`describe`, `group`.

## License

Business Source License 1.1. Production use is free except offering it as a competing hosted API workflow orchestration or API-agent execution service (such as Postman Flows or Jentic); see the Additional Use Grant in [LICENSE](./LICENSE). Converts to Apache 2.0 on December 9, 2030.
