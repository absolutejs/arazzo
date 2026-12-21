import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  executeArazzoWorkflow,
  parseArazzo,
  type ArazzoExecutionAdapter,
} from "../src";
import {
  clearArazzoHealthLog,
  createArazzoHealthChecks,
  type ArazzoHealthCheckName,
} from "../src/health";

beforeEach(() => clearArazzoHealthLog());
afterEach(() => clearArazzoHealthLog());

const document = parseArazzo(`
arazzo: 1.1.0
info:
  title: Provision
  version: 1.0.0
sourceDescriptions:
  - name: crm
    url: https://api.example/openapi.json
    type: openapi
workflows:
  - workflowId: provision
    steps:
      - stepId: create
        operationId: createCustomer
        successCriteria:
          - condition: $statusCode == 201
`);

const run = async (name: ArazzoHealthCheckName) => {
  const check = createArazzoHealthChecks({ graceMs: 0 }).find(
    (entry) => entry.name === name,
  );
  if (!check) throw new Error(`no check ${name}`);
  return check.check();
};

const execute = (adapter: ArazzoExecutionAdapter) =>
  executeArazzoWorkflow(document, "provision", { adapter });

describe("arazzo health", () => {
  test("names its three checks, all for the team", () => {
    const checks = createArazzoHealthChecks();
    expect(checks.map((check) => check.name)).toEqual([
      "arazzo_operations",
      "arazzo_criteria",
      "arazzo_authorization",
    ]);
    expect(checks.every((check) => check.describe?.audience === "team")).toBe(
      true,
    );
  });

  test("a workflow that runs records each part; a denial doesn't count", async () => {
    await execute({
      authorize: () => ({ kind: "allow" }),
      executeOperation: () => ({ statusCode: 201 }),
    });
    await expect(
      execute({
        authorize: () => ({ kind: "deny", reason: "no" }),
        executeOperation: () => ({ statusCode: 201 }),
      }),
    ).rejects.toThrow("no");
    for (const name of [
      "arazzo_operations",
      "arazzo_criteria",
      "arazzo_authorization",
    ] as const)
      expect(await run(name)).toMatchObject({
        observed: { failures: 0 },
        status: "pass",
      });
  });

  test("a failing operation is named by workflow and step", async () => {
    await expect(
      execute({
        authorize: () => ({ kind: "allow" }),
        executeOperation: () => {
          throw Object.assign(new Error("upstream"), { status: 401 });
        },
      }),
    ).rejects.toThrow();
    expect(await run("arazzo_operations")).toMatchObject({
      message: "A workflow operation failed: it refuses the app's credentials",
      observed: { failing: ["provision.create"] },
      status: "fail",
    });
  });

  test("one unmet criterion is quiet; a run of them fails", async () => {
    const unmet = () =>
      execute({
        authorize: () => ({ kind: "allow" }),
        executeOperation: () => ({ statusCode: 200 }),
      });
    await expect(unmet()).rejects.toThrow("Success criteria failed");
    expect((await run("arazzo_criteria")).status).toBe("pass");
    await expect(unmet()).rejects.toThrow();
    await expect(unmet()).rejects.toThrow();
    expect(await run("arazzo_criteria")).toMatchObject({
      message: expect.stringContaining("3 times in a row"),
      status: "fail",
    });
  });

  test("an authorizer with no decision is invalid", async () => {
    await expect(
      execute({
        authorize: () => undefined as never,
        executeOperation: () => ({ statusCode: 201 }),
      }),
    ).rejects.toThrow("no decision");
    expect(await run("arazzo_authorization")).toMatchObject({
      message: expect.stringContaining("it returns values it can't use"),
    });
  });
});
