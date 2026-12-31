import type { FastifyPluginAsync } from "fastify";
import {
  GetCapabilitiesResponse,
  type CapabilitiesResponse,
} from "@workspace/api-zod";

const capabilitiesRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get<{ Reply: { 200: CapabilitiesResponse } }>(
    "/capabilities",
    async (_request, reply) => {
      const payload = GetCapabilitiesResponse.parse(fastify.config.capabilities);
      return reply.code(200).send(payload);
    },
  );
};

export default capabilitiesRoutes;
