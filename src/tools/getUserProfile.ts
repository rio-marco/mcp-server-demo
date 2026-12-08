import { z } from "zod";

import { resolveUser } from "../services/userService.js";
import { PERMISSIONS } from "../types/principal.js";
import { toSafeUserProfile } from "../utils/serialize.js";
import { defineTool } from "./types.js";

const outputSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  email: z.string(),
  displayName: z.string(),
  roles: z.array(z.string()),
  permissions: z.array(z.string()),
  status: z.string(),
  createdAt: z.string().nullable(),
});

export const getUserProfileTool = defineTool({
  name: "get_user_profile",
  title: "Get user profile",
  description:
    "Return the profile of the authenticated user. Identity is derived from the verified access token; no user id argument is accepted.",
  access: "read",
  requiredPermission: PERMISSIONS.PROFILE_READ,
  inputSchema: z.object({}).strict(),
  outputSchema,
  async handler(_input, ctx) {
    const user = await resolveUser(ctx.principal);
    return toSafeUserProfile(user, ctx.principal);
  },
});
