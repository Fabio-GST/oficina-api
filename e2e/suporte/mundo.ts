import { randomInt } from 'node:crypto'
import {
  After,
  AfterAll,
  BeforeAll,
  setDefaultTimeout,
  setWorldConstructor,
  World,
  type IWorldOptions,
} from '@cucumber/cucumber'
import { errosDeContrato } from '../../tests/helpers/contrato.js'
import { aguardar, Api, compose, espia, URLS } from './ambiente.js'

// Cada passo espera mensagens atravessarem três serviços e o LocalStack.
setDefaultTimeout(120_000)

export interface ItemDoCatalogo {
  tipo: 'SERVICO' | 'PECA'
  id: string
  preco: number
}

let tokenDoAdmin: string

/** Estado de um cenário: a OS em jogo e o que foi criado nos outros serviços. */
export class MundoDaSaga extends World {
  os = new Api(URLS.os)
  billing = new Api(URLS.billing)
  execucao = new Api(URLS.execucao)
  readonly catalogo = new Map<string, ItemDoCatalogo>()
  ordemId!: string
  orcamentoId?: string
  pagamentoId?: string
  billingParado = false

  constructor(opcoes: IWorldOptions) {
    super(opcoes)
  }

  autenticar() {
    this.os = this.os.comToken(tokenDoAdmin)
    this.billing = this.billing.comToken(tokenDoAdmin)
    this.execucao = this.execucao.comToken(tokenDoAdmin)
  }

  ordem() {
    return this.os.exigir('GET', `/work-orders/${this.ordemId}`)
  }

  item(nome: string): ItemDoCatalogo {
    const item = this.catalogo.get(nome)
    if (!item) throw new Error(`"${nome}" não foi cadastrado no Contexto do cenário`)
    return item
  }
}

setWorldConstructor(MundoDaSaga)

const saude = (base: string) => `${new URL(base).origin}/health/ready`

BeforeAll(async () => {
  for (const [servico, base] of Object.entries(URLS)) {
    await aguardar(`o ${servico} responder`, async () => (await fetch(saude(base))).ok, 180_000)
  }
  const login = await new Api(URLS.os).exigir('POST', '/auth/login', {
    email: 'admin@oficina.com',
    senha: 'admin12345',
  })
  tokenDoAdmin = login.token
  await espia.iniciar()
})

AfterAll(async () => {
  await espia.parar()
})

After(async function (this: MundoDaSaga) {
  if (this.billingParado) {
    compose('start', 'billing')
    await aguardar('o Billing voltar', async () => (await fetch(saude(URLS.billing))).ok, 120_000)
  }
  if (!this.ordemId) return

  const mensagens = espia.daOrdem(this.ordemId)
  this.attach(
    JSON.stringify(
      mensagens.map(({ tipo, origem, causadaPor }) => ({ tipo, origem, causadaPor })),
      null,
      2
    ),
    'application/json'
  )

  // Toda mensagem que atravessou o barramento respeita o contrato comum.
  const violacoes = mensagens.flatMap((m) =>
    errosDeContrato(JSON.parse(m.corpo)).map((erro) => `${m.tipo}: ${erro}`)
  )
  if (violacoes.length > 0) {
    throw new Error(`Mensagens fora do contrato:\n${violacoes.join('\n')}`)
  }
})

/** CPF aleatório com dígitos verificadores válidos. */
export function cpfAleatorio(): string {
  const base = Array.from({ length: 9 }, () => randomInt(10))
  const digito = (numeros: number[]) => {
    const soma = numeros.reduce((total, n, i) => total + n * (numeros.length + 1 - i), 0)
    const resto = (soma * 10) % 11
    return resto === 10 ? 0 : resto
  }
  base.push(digito(base))
  base.push(digito(base))
  return base.join('')
}

/** Placa Mercosul aleatória (LLLNLNN). */
export function placaAleatoria(): string {
  const letra = () => String.fromCodePoint(65 + randomInt(26))
  return `${letra()}${letra()}${letra()}${randomInt(10)}${letra()}${randomInt(10)}${randomInt(10)}`
}
