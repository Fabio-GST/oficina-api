import { randomUUID } from 'node:crypto'
import type { Group } from '@japa/runner/core'
import app from '@adonisjs/core/services/app'
import testUtils from '@adonisjs/core/services/test_utils'
import { PublicadorEmMemoria } from '#shared/frameworks-drivers/mensageria/publicador-em-memoria'
import { RelogioDoSistema } from '#shared/frameworks-drivers/relogio-do-sistema'
import { PublicarPendentes } from '#shared/use-cases/publicar-pendentes'
import { ProcessadorDeMensagens } from '#shared/use-cases/processador-de-mensagens'
import type { ItemDeContrato, Mensagem } from '#shared/use-cases/mensagem'
import { Cliente } from '#modulos/clientes/entities/cliente'
import { Documento } from '#modulos/clientes/entities/objetos-de-valor/documento'
import { RepositorioDeClientesLucid } from '#modulos/clientes/interface-adapters/gateways/repositorio-de-clientes-lucid'
import { Veiculo } from '#modulos/veiculos/entities/veiculo'
import { Placa } from '#modulos/veiculos/entities/objetos-de-valor/placa'
import { RepositorioDeVeiculosLucid } from '#modulos/veiculos/interface-adapters/gateways/repositorio-de-veiculos-lucid'
import { CriarOrdemServico } from '#modulos/ordens-servico/use-cases/criar-ordem-servico'
import { RepositorioDeSagasSql } from '#modulos/ordens-servico/interface-adapters/gateways/repositorio-de-sagas-sql'
import { RepositorioDeOrdensServicoLucid } from '#modulos/ordens-servico/interface-adapters/gateways/repositorio-de-ordens-servico-lucid'
import { semearAdmin } from './banco.js'
import { errosDeContrato } from './contrato.js'
import { gerarCpf } from './dados.js'

/** Relógio controlado pelos testes de prazo. */
export class RelogioDeTeste extends RelogioDoSistema {
  private atual = new Date()

  agora(): Date {
    return new Date(this.atual)
  }

  avancarMinutos(minutos: number): void {
    this.atual = new Date(this.atual.getTime() + minutos * 60_000)
  }
}

export const relogio = new RelogioDeTeste()

/**
 * Isola os testes da Saga: transação global por teste, relógio controlado e
 * publicador em memória vazio.
 */
export function prepararSaga(group: Group, opts: { comAdmin?: boolean } = {}) {
  group.each.setup(() => testUtils.db().withGlobalTransaction())
  if (opts.comAdmin) group.each.setup(() => semearAdmin())
  group.each.setup(async () => {
    Object.assign(relogio, new RelogioDeTeste())
    app.container.swap(RelogioDoSistema, () => relogio)
    ;(await app.container.make(PublicadorEmMemoria)).limpar()
    return () => app.container.restore(RelogioDoSistema)
  })
}

/** Esvazia a caixa de saída e devolve tudo o que o OS Service publicou, na ordem. */
export async function mensagensPublicadas(): Promise<Mensagem[]> {
  const publicarPendentes = await app.container.make(PublicarPendentes)
  while ((await publicarPendentes.executar()) > 0) {
    // repete até não restar pendente
  }
  const publicador = await app.container.make(PublicadorEmMemoria)
  return [...publicador.publicadas]
}

/** Comandos (sem os eventos de status) publicados para a OS, na ordem. */
export async function comandosPublicados(ordemServicoId: string): Promise<string[]> {
  return (await mensagensPublicadas())
    .filter((m) => m.ordemServicoId === ordemServicoId)
    .map((m) => m.tipo)
    .filter((tipo) => !['OrdemServicoAberta', 'StatusDaOrdemServicoAlterado'].includes(tipo))
}

/** Última mensagem publicada do tipo dado. */
export async function publicada<D = Record<string, any>>(tipo: string): Promise<Mensagem<D>> {
  const mensagem = (await mensagensPublicadas()).filter((m) => m.tipo === tipo).at(-1)
  if (!mensagem) throw new Error(`Nenhuma mensagem ${tipo} publicada.`)
  return mensagem as Mensagem<D>
}

/** Placa no padrão Mercosul (AAA1A11), única por teste. */
function placaAleatoria() {
  const letra = () => String.fromCharCode(65 + Math.floor(Math.random() * 26))
  const digito = () => String(Math.floor(Math.random() * 10))
  return `${letra()}${letra()}${letra()}${digito()}${letra()}${digito()}${digito()}`
}

/** Cliente e veículo cadastrados (a OS exige os dois). */
export async function criarClienteEVeiculo(email: string | null = 'maria@cliente.test') {
  const cliente = Cliente.criar({
    nome: 'Maria Silva',
    documento: Documento.criar(gerarCpf()),
    email,
  })
  await (await app.container.make(RepositorioDeClientesLucid)).salvar(cliente)
  const veiculo = Veiculo.criar({
    clienteId: cliente.id,
    placa: Placa.criar(placaAleatoria()),
    marca: 'Fiat',
    modelo: 'Uno',
    ano: 2020,
  })
  await (await app.container.make(RepositorioDeVeiculosLucid)).salvar(veiculo)
  return { clienteId: cliente.id, veiculoId: veiculo.id }
}

export interface OrdemAberta {
  ordemId: string
  sagaId: string
  clienteId: string
}

/** Abre uma OS pelo caso de uso (como o POST /work-orders) e devolve os ids. */
export async function abrirOrdem(email?: string | null): Promise<OrdemAberta> {
  const { clienteId, veiculoId } = await criarClienteEVeiculo(email)
  const criar = await app.container.make(CriarOrdemServico)
  const ordem = await criar.executar({
    clienteId,
    veiculoId,
    descricaoDoProblema: 'Barulho ao frear',
  })
  const saga = await (await app.container.make(RepositorioDeSagasSql)).buscarPorOrdem(ordem.id)
  return { ordemId: ordem.id, sagaId: saga!.id, clienteId }
}

const ORIGEM_POR_TIPO: Record<string, 'execucao' | 'billing'> = {
  DiagnosticoIniciado: 'execucao',
  DiagnosticoConcluido: 'execucao',
  DiagnosticoFalhou: 'execucao',
  DiagnosticoCancelado: 'execucao',
  ExecucaoEnfileirada: 'execucao',
  ReservaDePecasFalhou: 'execucao',
  ExecucaoIniciada: 'execucao',
  ExecucaoFinalizada: 'execucao',
  ReservasLiberadas: 'execucao',
}

/**
 * Monta um evento de outro serviço para a Saga da OS e confere que ele segue o
 * contrato: os testes não podem passar com mensagens que os serviços reais não
 * enviariam.
 */
export function evento(tipo: string, ordem: OrdemAberta, dados: Record<string, unknown> = {}) {
  const mensagem: Mensagem = {
    id: randomUUID(),
    tipo,
    versao: 1,
    origem: ORIGEM_POR_TIPO[tipo] ?? 'billing',
    sagaId: ordem.sagaId,
    ordemServicoId: ordem.ordemId,
    ocorridoEm: new Date().toISOString(),
    dados,
  }
  const erros = errosDeContrato(mensagem)
  if (erros.length > 0) {
    throw new Error(`Evento de teste fora do contrato (${tipo}): ${erros.join('; ')}`)
  }
  return mensagem
}

/** Entrega uma mensagem ao OS Service, como faz o consumidor da fila. */
export async function receber(mensagem: Mensagem) {
  const processador = await app.container.make(ProcessadorDeMensagens)
  return processador.processar(mensagem)
}

/** Monta e entrega um evento de outro serviço. */
export function responder(tipo: string, ordem: OrdemAberta, dados: Record<string, unknown> = {}) {
  return receber(evento(tipo, ordem, dados))
}

export async function sagaDa(ordemId: string) {
  return (await app.container.make(RepositorioDeSagasSql)).buscarPorOrdem(ordemId)
}

export async function ordemDa(ordemId: string) {
  return (await app.container.make(RepositorioDeOrdensServicoLucid)).buscarPorId(ordemId)
}

export const ITENS: ItemDeContrato[] = [
  {
    tipo: 'SERVICO',
    referenciaId: randomUUID(),
    descricao: 'Troca de pastilhas',
    precoUnitarioCentavos: 18000,
    quantidade: 1,
  },
  {
    tipo: 'PECA',
    referenciaId: randomUUID(),
    descricao: 'Pastilha de freio',
    precoUnitarioCentavos: 12990,
    quantidade: 2,
  },
]
/** 180,00 + 2 × 129,90 */
export const TOTAL_CENTAVOS = 43980

export interface Andamento {
  orcamentoId: string
  pagamentoId: string
}

const EXPIRA = () => new Date(Date.now() + 86_400_000).toISOString()

/** Passos do caminho feliz, para levar a OS até um ponto do fluxo. */
export const passos = {
  async diagnosticar(ordem: OrdemAberta, revisao = 1) {
    await responder('DiagnosticoIniciado', ordem, { revisao })
    await responder('DiagnosticoConcluido', ordem, { revisao, itens: ITENS })
  },
  async orcar(ordem: OrdemAberta, revisao = 1): Promise<string> {
    const orcamentoId = randomUUID()
    await responder('OrcamentoGerado', ordem, {
      orcamentoId,
      revisao,
      totalCentavos: TOTAL_CENTAVOS,
      expiraEm: EXPIRA(),
    })
    return orcamentoId
  },
  async aprovar(ordem: OrdemAberta, orcamentoId: string): Promise<string> {
    const pagamentoId = randomUUID()
    await responder('OrcamentoAprovado', ordem, { orcamentoId })
    await responder('CobrancaGerada', ordem, {
      orcamentoId,
      pagamentoId,
      valorCentavos: TOTAL_CENTAVOS,
      linkDePagamento: 'https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=1',
      expiraEm: EXPIRA(),
    })
    return pagamentoId
  },
  async pagar(ordem: OrdemAberta, pagamentoId: string) {
    await responder('PagamentoConfirmado', ordem, {
      pagamentoId,
      valorCentavos: TOTAL_CENTAVOS,
      idExterno: '123456789',
    })
  },
  async enfileirar(ordem: OrdemAberta) {
    await responder('ExecucaoEnfileirada', ordem, { posicaoNaFila: 1 })
  },
  /** Leva a OS até aguardar o pagamento. */
  async ateAguardarPagamento(ordem: OrdemAberta): Promise<Andamento> {
    await passos.diagnosticar(ordem)
    const orcamentoId = await passos.orcar(ordem)
    const pagamentoId = await passos.aprovar(ordem, orcamentoId)
    return { orcamentoId, pagamentoId }
  },
}
