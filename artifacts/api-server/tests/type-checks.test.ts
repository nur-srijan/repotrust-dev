import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import type { AuthedRequest } from "../src/middlewares/requireAuth";
import type { buildApp } from "../src/app";
import type routes from "../src/routes";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
  ? true
  : false;
type AssertTrue<T extends true> = T;

// Compile-time type-level assertions (verified by `tsc -p tests/tsconfig.json --noEmit`)
type _CheckUserIdAugmentation = AssertTrue<
  Equal<FastifyRequest["userId"], string | undefined>
>;
type _CheckAuthedRequest = AssertTrue<Equal<AuthedRequest, FastifyRequest>>;
type _CheckBuildAppReturn = AssertTrue<
  Equal<ReturnType<typeof buildApp>, Promise<FastifyInstance>>
>;
type _CheckRoutesPlugin = AssertTrue<
  Equal<typeof routes, FastifyPluginAsync>
>;

describe("TypeScript Fastify type contracts", () => {
  it("preserves FastifyRequest.userId augmentation and buildApp/routes plugin types", () => {
    const ok: [
      _CheckUserIdAugmentation,
      _CheckAuthedRequest,
      _CheckBuildAppReturn,
      _CheckRoutesPlugin,
    ] = [true, true, true, true];
    assert.deepEqual(ok, [true, true, true, true]);
  });

  it("checks FastifyReply type compatibility", () => {
    const verifySignature = (
      _fn: (request: FastifyRequest, reply: FastifyReply) => Promise<void>,
    ) => true;
    assert.equal(verifySignature(async (_req, _reply) => {}), true);
  });
});
