import type { z } from 'zod';
import type {
  AllergenSchema,
  ApiErrorResponseSchema,
  CitySchema,
  DependencyCheckSchema,
  DependencyStatusSchema,
  DietSchema,
  DishVegTypeSchema,
  EvalTokenRequestSchema,
  EvalTokenResponseSchema,
  HealthResponseSchema,
  McpToolNameSchema,
  ReadyResponseSchema,
  StatusResponseSchema,
} from '../schemas/index.js';

export type City = z.infer<typeof CitySchema>;
export type Diet = z.infer<typeof DietSchema>;
export type DishVegType = z.infer<typeof DishVegTypeSchema>;
export type Allergen = z.infer<typeof AllergenSchema>;
export type McpToolName = z.infer<typeof McpToolNameSchema>;

export type DependencyStatus = z.infer<typeof DependencyStatusSchema>;
export type DependencyCheck = z.infer<typeof DependencyCheckSchema>;

export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
export type ReadyResponse = z.infer<typeof ReadyResponseSchema>;
export type StatusResponse = z.infer<typeof StatusResponseSchema>;

export type EvalTokenRequest = z.infer<typeof EvalTokenRequestSchema>;
export type EvalTokenResponse = z.infer<typeof EvalTokenResponseSchema>;

export interface ApiSuccessResponse<T> {
  success: true;
  data: T;
  requestId?: string;
  timestamp: string;
}

export type ApiResponse<T> = ApiSuccessResponse<T> | ApiErrorResponse;
