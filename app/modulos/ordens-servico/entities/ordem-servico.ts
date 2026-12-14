import { DateTime } from 'luxon'
import { RaizAgregado } from '#shared/entities/raiz-agregado'
import { ErroDeValidacao, RegraDeNegocioViolada } from '#shared/entities/erros'
import type { Dinheiro } from '#shared/entities/objetos-de-valor/dinheiro'
import { StatusOrdemServico, StatusOS } from './objetos-de-valor/status-ordem-servico.js'
import { PrioridadeOS } from './objetos-de-valor/prioridade-os.js'
import { ItemOrdemServico, type TipoItem } from './item-ordem-servico.js'
import { CalculadoraOrcamento } from './servicos/calculadora-orcamento.js'
import { OrdemServicoAberta } from './eventos/ordem-servico-aberta.js'
import { StatusDaOrdemAlterado } from './eventos/status-da-ordem-alterado.js'

export interface RegistroStatus {
  status: StatusOS
  ocorridoEm: DateTime
}

/** Item vindo do diagnóstico (Execução Service), com o preço vigente. */
export interface ItemDiagnosticado {
  tipo: TipoItem
  referenciaId: string
  descricao: string
  precoUnitario: Dinheiro
  quantidade: number
}

interface PropsOrdemServico {
  id?: string
  clienteId: string
  veiculoId: string
  descricaoDoProblema: string
  status: StatusOrdemServico
  prioridade: PrioridadeOS
  itens: ItemOrdemServico[]
  historico: RegistroStatus[]
  criadaEm: DateTime
}

/** Status a partir dos quais a OS ainda pode ser cancelada (o reparo não começou). */
const CANCELAVEIS: StatusOS[] = [
  StatusOS.RECEBIDA,
  StatusOS.EM_DIAGNOSTICO,
  StatusOS.AGUARDANDO_APROVACAO,
  StatusOS.AGUARDANDO_PAGAMENTO,
]

/**
 * Ordem de Serviço (OS): aggregate root do OS Service. Guarda o pedido do
 * cliente, a máquina de estados e o histórico para métricas. Diagnóstico,
 * orçamento, pagamento e execução acontecem nos outros serviços; a OS recebe os
 * resultados pela Saga (orquestrador) e reflete o andamento. Os itens são a
 * cópia do diagnóstico vigente, com os preços que formam o orçamento.
 */
export class OrdemServico extends RaizAgregado {
  private _clienteId: string
  private _veiculoId: string
  private _descricaoDoProblema: string
  private _status: StatusOrdemServico
  private _prioridade: PrioridadeOS
  private _itens: ItemOrdemServico[]
  private _historico: RegistroStatus[]
  private _criadaEm: DateTime

  private constructor(props: PropsOrdemServico) {
    super(props.id)
    this._clienteId = props.clienteId
    this._veiculoId = props.veiculoId
    this._descricaoDoProblema = props.descricaoDoProblema
    this._status = props.status
    this._prioridade = props.prioridade
    this._itens = props.itens
    this._historico = props.historico
    this._criadaEm = props.criadaEm
  }

  /** Abre uma nova OS no estado RECEBIDA. */
  static criar(props: {
    clienteId: string
    veiculoId: string
    descricaoDoProblema?: string | null
    prioridade?: PrioridadeOS
  }): OrdemServico {
    const descricao = props.descricaoDoProblema?.trim() ?? ''
    if (descricao.length > 1000) {
      throw new ErroDeValidacao('A descrição do problema deve ter no máximo 1000 caracteres.')
    }
    const agora = DateTime.now()
    const status = StatusOrdemServico.inicial()
    const ordem = new OrdemServico({
      clienteId: props.clienteId,
      veiculoId: props.veiculoId,
      descricaoDoProblema: descricao,
      status,
      prioridade: props.prioridade ?? PrioridadeOS.NORMAL,
      itens: [],
      historico: [{ status: status.valor, ocorridoEm: agora }],
      criadaEm: agora,
    })
    ordem.registrarEvento(new OrdemServicoAberta(ordem.id, ordem.clienteId, ordem.veiculoId))
    return ordem
  }

  static reconstituir(props: PropsOrdemServico & { id: string }): OrdemServico {
    return new OrdemServico(props)
  }

  /** Altera o status respeitando a máquina de estados e registra o histórico. */
  private transitarPara(novo: StatusOS): void {
    const anterior = this._status.valor
    this._status = this._status.transitarPara(novo)
    this._historico.push({ status: novo, ocorridoEm: DateTime.now() })
    this.registrarEvento(new StatusDaOrdemAlterado(this.id, anterior, novo))
  }

  private exigir(status: StatusOS, acao: string): void {
    if (this._status.valor !== status) {
      throw new RegraDeNegocioViolada(
        `Não é possível ${acao}: a OS está ${this._status.valor}, e não ${status}.`
      )
    }
  }

  /** O mecânico assumiu o diagnóstico: RECEBIDA → EM_DIAGNOSTICO. */
  iniciarDiagnostico(): void {
    this.exigir(StatusOS.RECEBIDA, 'iniciar o diagnóstico')
    this.transitarPara(StatusOS.EM_DIAGNOSTICO)
  }

  /**
   * Registra os itens do diagnóstico concluído, que formam o orçamento.
   * Substitui os da revisão anterior (renegociação).
   */
  registrarDiagnostico(itens: ItemDiagnosticado[]): void {
    this.exigir(StatusOS.EM_DIAGNOSTICO, 'registrar o diagnóstico')
    if (itens.length === 0) {
      throw new RegraDeNegocioViolada('O diagnóstico precisa ter ao menos um item.')
    }
    this._itens = itens.map((item) => ItemOrdemServico.criar(item))
  }

  /** O orçamento foi enviado ao cliente: EM_DIAGNOSTICO → AGUARDANDO_APROVACAO. */
  aguardarAprovacao(): void {
    this.exigir(StatusOS.EM_DIAGNOSTICO, 'aguardar a aprovação')
    if (this._itens.length === 0) {
      throw new RegraDeNegocioViolada('Não há orçamento sem os itens do diagnóstico.')
    }
    this.transitarPara(StatusOS.AGUARDANDO_APROVACAO)
  }

  /** O cliente aprovou: AGUARDANDO_APROVACAO → AGUARDANDO_PAGAMENTO. */
  aguardarPagamento(): void {
    this.exigir(StatusOS.AGUARDANDO_APROVACAO, 'aguardar o pagamento')
    this.transitarPara(StatusOS.AGUARDANDO_PAGAMENTO)
  }

  /** O cliente recusou o orçamento: AGUARDANDO_APROVACAO → RECUSADA (terminal). */
  recusar(): void {
    this.exigir(StatusOS.AGUARDANDO_APROVACAO, 'recusar o orçamento')
    this.transitarPara(StatusOS.RECUSADA)
  }

  /** Renegociação: AGUARDANDO_APROVACAO → EM_DIAGNOSTICO, para uma nova revisão. */
  renegociar(): void {
    this.exigir(StatusOS.AGUARDANDO_APROVACAO, 'renegociar')
    this.transitarPara(StatusOS.EM_DIAGNOSTICO)
  }

  /** Pago e com as peças reservadas, entrou na fila: AGUARDANDO_PAGAMENTO → EM_EXECUCAO. */
  iniciarExecucao(): void {
    this.exigir(StatusOS.AGUARDANDO_PAGAMENTO, 'iniciar a execução')
    this.transitarPara(StatusOS.EM_EXECUCAO)
  }

  /** Reparo concluído: EM_EXECUCAO → FINALIZADA. */
  finalizar(): void {
    this.exigir(StatusOS.EM_EXECUCAO, 'finalizar')
    this.transitarPara(StatusOS.FINALIZADA)
  }

  /** Entrega do veículo ao cliente: FINALIZADA → ENTREGUE. */
  entregar(): void {
    this.exigir(StatusOS.FINALIZADA, 'entregar o veículo')
    this.transitarPara(StatusOS.ENTREGUE)
  }

  /** Resultado de uma compensação: a OS é encerrada antes do reparo. */
  cancelar(): void {
    if (!this.podeSerCancelada) {
      throw new RegraDeNegocioViolada(
        `A OS não pode ser cancelada no status ${this._status.valor}.`
      )
    }
    this.transitarPara(StatusOS.CANCELADA)
  }

  get podeSerCancelada(): boolean {
    return CANCELAVEIS.includes(this._status.valor)
  }

  /** Orçamento atual da OS (soma dos itens do diagnóstico). */
  orcamento(): Dinheiro {
    return CalculadoraOrcamento.calcular(this._itens)
  }

  /**
   * Duração da execução em minutos (de EM_EXECUCAO até FINALIZADA), ou `null`
   * quando a OS ainda não foi finalizada.
   */
  duracaoExecucaoMinutos(): number | null {
    const inicio = this._historico.find((h) => h.status === StatusOS.EM_EXECUCAO)
    const fim = this._historico.find((h) => h.status === StatusOS.FINALIZADA)
    if (!inicio || !fim) {
      return null
    }
    return fim.ocorridoEm.diff(inicio.ocorridoEm, 'minutes').minutes
  }

  get clienteId(): string {
    return this._clienteId
  }

  get veiculoId(): string {
    return this._veiculoId
  }

  get descricaoDoProblema(): string {
    return this._descricaoDoProblema
  }

  get status(): StatusOrdemServico {
    return this._status
  }

  get prioridade(): PrioridadeOS {
    return this._prioridade
  }

  get itens(): ReadonlyArray<ItemOrdemServico> {
    return this._itens
  }

  get historico(): ReadonlyArray<RegistroStatus> {
    return this._historico
  }

  get criadaEm(): DateTime {
    return this._criadaEm
  }
}
