import { randomBytes, randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  integerRupeesToPaise,
  type EvalTokenRequest,
  type EvalTokenResponse,
} from '@twiggy/shared';
import type { Logger } from 'pino';
import { insertEvalProfileRow } from '../repositories/profile.repository.js';
import { AppError } from '../utils/errors.js';
import { createMcpTokenWithTtlHours } from './mcpToken.service.js';

export interface EvalUserProvisioner {
  createAuthUser: (input: {
    email: string;
    password: string;
    isEvalUser: true;
  }) => Promise<{ id: string }>;
  deleteAuthUser: (userId: string) => Promise<void>;
}

export function createSupabaseEvalUserProvisioner(
  adminClient: SupabaseClient,
): EvalUserProvisioner {
  return {
    async createAuthUser(input) {
      const { data, error } = await adminClient.auth.admin.createUser({
        email: input.email,
        password: input.password,
        email_confirm: true,
        app_metadata: { is_eval_user: true },
      });

      if (error || !data.user?.id) {
        throw new AppError({
          statusCode: 503,
          code: 'EVAL_USER_CREATION_FAILED',
          message: 'Could not provision evaluation account',
        });
      }

      return { id: data.user.id };
    },

    async deleteAuthUser(userId) {
      await adminClient.auth.admin.deleteUser(userId);
    },
  };
}

/**
 * Provisions a fresh isolated evaluation user with the supplied dietary/city/allergen/budget
 * profile and returns a scoped MCP bearer token. Rolls back the synthetic auth user
 * (cascading to profiles and mcp_tokens) if any subsequent step fails.
 */
export async function issueEvaluationToken(options: {
  adminClient: SupabaseClient;
  provisioner: EvalUserProvisioner;
  request: EvalTokenRequest;
  ttlHours: number;
  logger: Logger;
}): Promise<EvalTokenResponse> {
  const { adminClient, provisioner, request, ttlHours, logger } = options;

  const syntheticEmail = `eval-${randomUUID()}@eval.twiggy.internal`;
  const randomPassword = randomBytes(32).toString('base64url');
  const budgetPaise = request.budget !== undefined ? integerRupeesToPaise(request.budget) : null;

  const createdUser = await provisioner.createAuthUser({
    email: syntheticEmail,
    password: randomPassword,
    isEvalUser: true,
  });

  try {
    await insertEvalProfileRow(adminClient, {
      user_id: createdUser.id,
      city: request.city,
      diet: request.diet,
      allergens: [...request.allergens],
      default_budget_paise: budgetPaise,
    });

    const tokenResult = await createMcpTokenWithTtlHours(
      adminClient,
      createdUser.id,
      'eval-session',
      ttlHours,
    );

    return { token: tokenResult.token };
  } catch (error) {
    logger.warn(
      { userId: createdUser.id },
      'Evaluation provisioning failed; running compensating cleanup',
    );
    try {
      await provisioner.deleteAuthUser(createdUser.id);
    } catch (cleanupError) {
      logger.error(
        { err: cleanupError, userId: createdUser.id },
        'Compensating cleanup of evaluation user failed',
      );
    }
    throw error;
  }
}
