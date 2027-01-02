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
import {
  BillingCycle,
  StaticIpMode,
  StrategyType,
  SubscriptionPlan,
  SubscriptionStatus,
} from '@prisma/client';

export class UpdateUserSubscriptionDto {
  @IsEnum(SubscriptionPlan)
  plan!: SubscriptionPlan;

  @IsEnum(SubscriptionStatus)
  @IsOptional()
  status?: SubscriptionStatus;

  @IsEnum(BillingCycle)
  @IsOptional()
  billingCycle?: BillingCycle;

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

  @IsEnum(StaticIpMode)
  @IsOptional()
  staticIpMode?: StaticIpMode;

  @IsString()
  @IsOptional()
  assignedStaticIp?: string | null;

  /** Plaintext proxy URL (`http://user:pass@ip:port` or `socks5://...`). Empty/null clears; undefined leaves unchanged. */
  @IsString()
  @IsOptional()
  proxyUrl?: string | null;

  @IsString()
  @IsOptional()
  staticIpLabel?: string | null;
}
