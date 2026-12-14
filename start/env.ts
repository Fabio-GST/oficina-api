/*
|--------------------------------------------------------------------------
| Environment variables service
|--------------------------------------------------------------------------
|
| The `Env.create` method creates an instance of the Env service. The
| service validates the environment variables and also cast values
| to JavaScript data types.
|
*/

import { Env } from '@adonisjs/core/env'

export default await Env.create(new URL('../', import.meta.url), {
  NODE_ENV: Env.schema.enum(['development', 'production', 'test'] as const),
  PORT: Env.schema.number(),
  APP_KEY: Env.schema.string(),
  HOST: Env.schema.string({ format: 'host' }),
  LOG_LEVEL: Env.schema.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']),

  /*
  |----------------------------------------------------------
  | Variables for configuring database connection
  |----------------------------------------------------------
  */
  DB_CONNECTION: Env.schema.enum.optional(['mysql', 'sqlite'] as const),
  DB_HOST: Env.schema.string({ format: 'host' }),
  DB_PORT: Env.schema.number(),
  DB_USER: Env.schema.string(),
  DB_PASSWORD: Env.schema.string.optional(),
  DB_DATABASE: Env.schema.string(),

  /*
  |----------------------------------------------------------
  | Variables for configuring JWT authentication
  |----------------------------------------------------------
  */
  JWT_SECRET: Env.schema.string(),
  JWT_EXPIRES_IN: Env.schema.string.optional(),

  /*
  |----------------------------------------------------------
  | Mensageria: "aws" (SNS + SQS) ou "memoria" (sem broker).
  |----------------------------------------------------------
  */
  MENSAGERIA_DRIVER: Env.schema.enum.optional(['aws', 'memoria'] as const),
  SNS_TOPICO_ARN: Env.schema.string.optional(),
  SQS_FILA_URL: Env.schema.string.optional(),
  SQS_DLQ_URL: Env.schema.string.optional(),
  AWS_REGION: Env.schema.string.optional(),

  /*
  |----------------------------------------------------------
  | Prazos da Saga, em minutos (ADR 0008). Vencido o prazo do
  | passo, a Saga compensa o que já foi feito.
  |----------------------------------------------------------
  */
  PRAZO_DIAGNOSTICO_MINUTOS: Env.schema.number.optional(),
  PRAZO_APROVACAO_MINUTOS: Env.schema.number.optional(),
  PRAZO_PAGAMENTO_MINUTOS: Env.schema.number.optional(),
  PRAZO_RESPOSTA_MINUTOS: Env.schema.number.optional(),

  /*
  |----------------------------------------------------------
  | Notificação ao cliente (log em dev/test; e-mail via SMTP)
  |----------------------------------------------------------
  */
  NOTIFICACAO_DRIVER: Env.schema.enum.optional(['log', 'email'] as const),
  SMTP_HOST: Env.schema.string.optional(),
  SMTP_PORT: Env.schema.number.optional(),
  SMTP_USER: Env.schema.string.optional(),
  SMTP_PASSWORD: Env.schema.string.optional(),
  MAIL_FROM: Env.schema.string.optional(),

  /*
  |----------------------------------------------------------
  | Observabilidade (New Relic). Sem a license key o agente e a
  | telemetria de negócio ficam desligados (local e testes).
  |----------------------------------------------------------
  */
  NEW_RELIC_LICENSE_KEY: Env.schema.string.optional(),
  NEW_RELIC_APP_NAME: Env.schema.string.optional(),
})
