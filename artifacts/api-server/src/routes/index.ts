import type { FastifyPluginAsync } from "fastify";
import healthRoutes from "./health";
import capabilitiesRoutes from "./capabilities";
import scansRoutes from "./scans";
import meRoutes from "./me";
import githubOauthRoutes from "./github-oauth";

const routes: FastifyPluginAsync = async (fastify) => {
  await fastify.register(healthRoutes);
  await fastify.register(capabilitiesRoutes);
  await fastify.register(scansRoutes);
  await fastify.register(meRoutes);
  await fastify.register(githubOauthRoutes);
};

export default routes;
