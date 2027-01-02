import { IsEnum, IsString, IsNotEmpty, IsOptional, IsBoolean } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { BrokerType } from '@prisma/client';

export class ConnectBrokerDto {
  @ApiProperty({ enum: BrokerType })
  @IsEnum(BrokerType)
  broker: BrokerType;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  clientId: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  apiKey: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  apiSecret: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  password?: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  totpSecret?: string;
}

export class UpdateBrokerStaticIpDto {
  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  assignedStaticIp?: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  proxyUrl?: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  staticIpLabel?: string;

  @ApiProperty({ required: false })
  @IsBoolean()
  @IsOptional()
  clear?: boolean;
}
