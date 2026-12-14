import { execFileSync } from 'node:child_process'
import { setTimeout as esperar } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { PublishCommand, SNSClient, type MessageAttributeValue } from '@aws-sdk/client-sns'
import {
  DeleteMessageBatchCommand,
  GetQueueAttributesCommand,
  PurgeQueueCommand,
  ReceiveMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs'

/*
 * Acesso ao ambiente de e2e/docker-compose.yml: os três serviços por HTTP e o
 * LocalStack pelo SDK da AWS. Os endereços podem ser trocados por variáveis
 * de ambiente para apontar a suíte para outro ambiente.
 */
const LOCALSTACK = process.env.SAGA_LOCALSTACK_URL ?? 'http://localhost:4566'

export const URLS = {
  os: process.env.SAGA_OS_URL ?? 'http://localhost:4333',
  billing: process.env.SAGA_BILLING_URL ?? 'http://localhost:4334/billing',
  execucao: process.env.SAGA_EXECUCAO_URL ?? 'http://localhost:4335/execucao',
}

export const SEGREDO_DA_SIMULACAO =
  process.env.SAGA_SIMULACAO_SEGREDO ?? 'segredo-local-da-simulacao'
const TOPICO = 'arn:aws:sns:us-east-1:000000000000:oficina-eventos-local'
export const fila = (nome: string) => `${LOCALSTACK}/000000000000/${nome}`

const configuracaoAws = {
  region: 'us-east-1',
  endpoint: LOCALSTACK,
  credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
}
const sqs = new SQSClient(configuracaoAws)
const sns = new SNSClient(configuracaoAws)

/** Repete a verificação até ela devolver um valor ou o prazo acabar. */
export async function aguardar<T>(
  descricao: string,
  verificar: () => Promise<T | undefined | null | false>,
  limiteMs = 60_000
): Promise<T> {
  const inicio = Date.now()
  let ultimoErro: unknown
  while (Date.now() - inicio < limiteMs) {
    try {
      const resultado = await verificar()
      if (resultado) return resultado
    } catch (erro) {
      ultimoErro = erro
    }
    await esperar(500)
  }
  const detalhe = ultimoErro instanceof Error ? `: ${ultimoErro.message}` : ''
  throw new Error(`Tempo esgotado aguardando ${descricao}${detalhe}`)
}

export interface Resposta<T = any> {
  status: number
  corpo: T
}

/** Cliente HTTP de um serviço, com o token do portador quando houver. */
export class Api {
  constructor(
    private readonly base: string,
    private readonly token?: string
  ) {}

  comToken(token: string) {
    return new Api(this.base, token)
  }

  async chamar<T = any>(
    metodo: string,
    caminho: string,
    corpo?: unknown,
    cabecalhos: Record<string, string> = {}
  ): Promise<Resposta<T>> {
    const resposta = await fetch(this.base + caminho, {
      method: metodo,
      headers: {
        'content-type': 'application/json',
        ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
        ...cabecalhos,
      },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
    })
    const texto = await resposta.text()
    return { status: resposta.status, corpo: texto ? JSON.parse(texto) : undefined }
  }

  /** Como `chamar`, mas falha em qualquer status fora de 2xx. */
  async exigir<T = any>(
    metodo: string,
    caminho: string,
    corpo?: unknown,
    cabecalhos?: Record<string, string>
  ): Promise<T> {
    const resposta = await this.chamar<T>(metodo, caminho, corpo, cabecalhos)
    if (resposta.status < 200 || resposta.status >= 300) {
      throw new Error(
        `${metodo} ${this.base}${caminho} respondeu ${resposta.status}: ${JSON.stringify(resposta.corpo)}`
      )
    }
    return resposta.corpo
  }
}

export interface MensagemNoBarramento {
  id: string
  tipo: string
  origem: string
  sagaId: string
  ordemServicoId: string
  causadaPor?: string
  dados: Record<string, any>
  /** Corpo e atributos exatamente como chegaram, para reentregar a mensagem. */
  corpo: string
  atributos: Record<string, string>
}

/**
 * Lê a fila "espiã", que assina o tópico sem filtro: guarda tudo o que os três
 * serviços publicam, na ordem de chegada.
 */
class Espia {
  readonly mensagens: MensagemNoBarramento[] = []
  private ativa = false
  private laco?: Promise<void>

  async iniciar() {
    await sqs.send(new PurgeQueueCommand({ QueueUrl: fila('oficina-espia-local') })).catch(() => {})
    this.ativa = true
    this.laco = this.ouvir()
  }

  async parar() {
    this.ativa = false
    await this.laco
  }

  daOrdem(ordemServicoId: string, tipo?: string) {
    return this.mensagens.filter(
      (m) => m.ordemServicoId === ordemServicoId && (tipo === undefined || m.tipo === tipo)
    )
  }

  private async ouvir() {
    const QueueUrl = fila('oficina-espia-local')
    while (this.ativa) {
      try {
        const { Messages = [] } = await sqs.send(
          new ReceiveMessageCommand({
            QueueUrl,
            MaxNumberOfMessages: 10,
            WaitTimeSeconds: 1,
            MessageAttributeNames: ['All'],
          })
        )
        for (const bruta of Messages) {
          const atributos: Record<string, string> = {}
          for (const [nome, valor] of Object.entries(bruta.MessageAttributes ?? {})) {
            if (valor.StringValue !== undefined) atributos[nome] = valor.StringValue
          }
          this.mensagens.push({ ...JSON.parse(bruta.Body!), corpo: bruta.Body!, atributos })
        }
        if (Messages.length > 0) {
          await sqs.send(
            new DeleteMessageBatchCommand({
              QueueUrl,
              Entries: Messages.map((m, i) => ({ Id: String(i), ReceiptHandle: m.ReceiptHandle! })),
            })
          )
        }
      } catch {
        await esperar(500)
      }
    }
  }
}

export const espia = new Espia()

/** Publica de novo, com o mesmo id e os mesmos atributos, uma mensagem já entregue. */
export async function reentregar(mensagem: MensagemNoBarramento) {
  const atributos: Record<string, MessageAttributeValue> = {}
  for (const [nome, valor] of Object.entries(mensagem.atributos)) {
    atributos[nome] = { DataType: nome === 'versao' ? 'Number' : 'String', StringValue: valor }
  }
  await sns.send(
    new PublishCommand({ TopicArn: TOPICO, Message: mensagem.corpo, MessageAttributes: atributos })
  )
}

/** Mensagens esperando consumo na fila de um serviço. */
export async function mensagensNaFila(nome: string): Promise<number> {
  const { Attributes } = await sqs.send(
    new GetQueueAttributesCommand({
      QueueUrl: fila(nome),
      AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible'],
    })
  )
  return (
    Number(Attributes?.ApproximateNumberOfMessages ?? 0) +
    Number(Attributes?.ApproximateNumberOfMessagesNotVisible ?? 0)
  )
}

const COMPOSE = fileURLToPath(new URL('../docker-compose.yml', import.meta.url))

/** Para ou religa um serviço do docker compose (serviço indisponível). */
export function compose(...argumentos: string[]) {
  execFileSync('docker', ['compose', '-f', COMPOSE, ...argumentos], { stdio: 'pipe' })
}
