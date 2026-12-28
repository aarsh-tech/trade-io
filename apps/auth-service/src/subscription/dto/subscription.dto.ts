import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { StrategyType, SubscriptionPlan, SubscriptionStatus } from '@prisma/client';

export class UpdateUserSubscriptionDto {
  @IsEnum(SubscriptionPlan)
  plan!: SubscriptionPlan;

  @IsEnum(SubscriptionStatus)
  @IsOptional()
  status?: SubscriptionStatus;

  /** Optional quick extension in days (e.g. 30, 90, 365). Ignored if expiresAt is explicitly supplied. */
  @IsInt()
  @Min(1)
  @Max(3650)
  @IsOptional()
  durationDays?: number;

  @IsDateString()
  @IsOptional()
  expiresAt?: string | null;

  @IsInt()
  @Min(-1)
  @Max(50)
  @IsOptional()
  maxLiveStrategies?: number;

  @IsBoolean()
  @IsOptional()
  allowAllStrategies?: boolean;

  @IsArray()
  @IsEnum(StrategyType, { each: true })
  @IsOptional()
  allowedStrategies?: StrategyType[];

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  allowedPages?: string[];

  @IsBoolean()
  @IsOptional()
  allowLiveTrading?: boolean;

  @IsBoolean()
  @IsOptional()
  allowScanners?: boolean;

  @IsString()
  @IsOptional()
  notes?: string | null;
}
