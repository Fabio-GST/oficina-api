import { RaizAgregado } from '#shared/entities/raiz-agregado'
import { RegraDeNegocioViolada } from '#shared/entities/erros'
import {
  CompensacaoDaSagaIniciada,
  PrazoDaSagaVencido,
  SagaEncerrada,
} from '../eventos/eventos-da-saga.js'

/** Estado da Saga (ADR 0008). */
export enum EstadoDaSaga {
  EM_ANDAMENTO = 'EM_ANDAMENTO',
  COMPENSANDO = 'COMPENSANDO',
  CONCLUIDA = 'CONCLUIDA',
  COMPENSADA = 'COMPENSADA',
  FALHA_NA_COMPENSACAO = 'FALHA_NA_COMPENSACAO',
}

/** Passo em que a Saga aguarda uma resposta. */
export enum PassoDaSaga {
  DIAGNOSTICO = 'DIAGNOSTICO',
  ORCAMENTO = 'ORCAMENTO',
  APROVACAO = 'APROVACAO',
  PAGAMENTO = 'PAGAMENTO',
  RESERVA = 'RESERVA',
  EXECUCAO = 'EXECUCAO',
  COMPENSACAO = 'COMPENSACAO',
  ENCERRADA = 'ENCERRADA',
}

/** Comandos que desfazem um passo já iniciado. */
export type TipoDeCompensacao =
  | 'CancelarDiagnostico'
  | 'CancelarOrcamento'
  | 'EstornarPagamento'
  | 'LiberarReservas'

/** Como a OS termina quando a Saga é compensada. */
export type Desfecho = 'RECUSADA' | 'CANCELADA'

/**
 * Comando decidido pela Saga. Os `dados` trazem o que a Saga conhece
 * (identificadores, revisão, motivo); o orquestrador completa com os dados da
 * OS, do cliente e do veículo ao montar a mensagem.
 */
export interface ComandoDaSaga {
  tipo: string
  dados: Record<string, unknown>
}

export interface DadosDaSaga {
  orcamentoId?: string
  pagamentoId?: string
  linkDePagamento?: string
  posicaoNaFila?: number
  desfecho?: Desfecho
  /** Compensação enviada e ainda sem resposta. */
  aguardando?: TipoDeCompensacao
  /** Reenvios da compensação em curso por falta de resposta. */
  reenvios?: number
}

export interface RegistroDaSaga {
  em: string
  evento: string
  detalhe?: string
}

/**
 * Prazos de cada espera, em minutos. As esperas humanas (diagnóstico, decisão
 * do cliente, pagamento) são longas; a resposta automática de um serviço é
 * curta. Ao vencer, a Saga compensa o que já foi feito.
 */
export interface PrazosDaSaga {
  diagnosticoMinutos: number
  aprovacaoMinutos: number
  pagamentoMinutos: number
  respostaMinutos: number
}

export const PRAZOS_PADRAO: PrazosDaSaga = {
  diagnosticoMinutos: 72 * 60,
  // O Billing expira o orçamento em 7 dias e a cobrança em 24 h; o prazo do
  // orquestrador é a rede de segurança caso essas respostas se percam.
  aprovacaoMinutos: 8 * 24 * 60,
  pagamentoMinutos: 48 * 60,
  respostaMinutos: 30,
}

/** Reenvios de uma compensação sem resposta antes de pedir ação manual. */
export const LIMITE_DE_REENVIOS = 3

interface PropsSaga {
  id?: string
  ordemServicoId: string
  estado: EstadoDaSaga
  passo: PassoDaSaga
  prazoDoPasso: Date | null
  revisao: number
  dados: DadosDaSaga
  compensacoes: TipoDeCompensacao[]
  historico: RegistroDaSaga[]
  motivo: string | null
  criadaEm: Date
}

/** Tamanho máximo do motivo no contrato das mensagens e na tabela `sagas`. */
const MOTIVO_MAXIMO = 500

const limitar = (texto: string) =>
  texto.length > MOTIVO_MAXIMO ? `${texto.slice(0, MOTIVO_MAXIMO - 1)}…` : texto

const motivoDe = (motivo: string | undefined | null, padrao: string) =>
  motivo && motivo.trim().length > 0 ? motivo.trim() : padrao

/**
 * Saga da Ordem de Serviço, o estado do orquestrador (ADR 0008).
 *
 * Decide **qual o próximo passo**: a cada resposta dos outros serviços devolve
 * os comandos a enviar. Cada passo iniciado empilha a compensação que o desfaz;
 * numa falha, as compensações são enviadas uma a uma, na ordem inversa, cada
 * uma aguardando a sua resposta. Respostas repetidas, fora de ordem ou de uma
 * revisão antiga são ignoradas; um efeito positivo que chega depois de a Saga
 * desistir (orçamento gerado, pagamento confirmado, execução enfileirada) é
 * desfeito com a compensação correspondente.
 */
export class SagaDaOrdem extends RaizAgregado {
  private _ordemServicoId: string
  private _estado: EstadoDaSaga
  private _passo: PassoDaSaga
  private _prazoDoPasso: Date | null
  private _revisao: number
  private _dados: DadosDaSaga
  private _compensacoes: TipoDeCompensacao[]
  private _historico: RegistroDaSaga[]
  private _motivo: string | null
  private _criadaEm: Date

  private constructor(
    props: PropsSaga,
    private readonly prazos: PrazosDaSaga
  ) {
    super(props.id)
    this._ordemServicoId = props.ordemServicoId
    this._estado = props.estado
    this._passo = props.passo
    this._prazoDoPasso = props.prazoDoPasso
    this._revisao = props.revisao
    this._dados = props.dados
    this._compensacoes = props.compensacoes
    this._historico = props.historico
    this._motivo = props.motivo
    this._criadaEm = props.criadaEm
  }

  /** Abre a Saga de uma OS recém-criada e pede o diagnóstico. */
  static iniciar(
    ordemServicoId: string,
    agora: Date,
    prazos: PrazosDaSaga = PRAZOS_PADRAO
  ): { saga: SagaDaOrdem; comandos: ComandoDaSaga[] } {
    const saga = new SagaDaOrdem(
      {
        ordemServicoId,
        estado: EstadoDaSaga.EM_ANDAMENTO,
        passo: PassoDaSaga.DIAGNOSTICO,
        prazoDoPasso: null,
        revisao: 1,
        dados: {},
        compensacoes: [],
        historico: [],
        motivo: null,
        criadaEm: agora,
      },
      prazos
    )
    saga.registrar(agora, 'SagaIniciada')
    return { saga, comandos: saga.pedirDiagnostico(agora) }
  }

  static reconstituir(props: PropsSaga & { id: string }, prazos: PrazosDaSaga = PRAZOS_PADRAO) {
    return new SagaDaOrdem(props, prazos)
  }

  // ---------------------------------------------------------------------------
  // Caminho feliz
  // ---------------------------------------------------------------------------

  /** O Execução Service concluiu o diagnóstico: pede o orçamento ao Billing. */
  diagnosticoConcluido(revisao: number, agora: Date): ComandoDaSaga[] {
    if (!this.aguarda(PassoDaSaga.DIAGNOSTICO) || revisao !== this._revisao) return []
    this.avancar(PassoDaSaga.ORCAMENTO, agora, this.prazos.respostaMinutos)
    this.registrar(agora, 'DiagnosticoConcluido', `revisão ${revisao}`)
    return [{ tipo: 'GerarOrcamento', dados: { revisao } }]
  }

  /** Orçamento enviado ao cliente: aguarda a decisão. */
  orcamentoGerado(orcamentoId: string, revisao: number, agora: Date): ComandoDaSaga[] {
    if (this.aguarda(PassoDaSaga.ORCAMENTO) && revisao === this._revisao) {
      this._dados.orcamentoId = orcamentoId
      this._compensacoes.push('CancelarOrcamento')
      this.avancar(PassoDaSaga.APROVACAO, agora, this.prazos.aprovacaoMinutos)
      this.registrar(agora, 'OrcamentoGerado', orcamentoId)
      return []
    }
    if (this._dados.orcamentoId === orcamentoId) return [] // repetida
    // Orçamento de uma revisão abandonada ou de uma Saga que já desistiu.
    this.registrar(agora, 'OrcamentoDescartado', orcamentoId)
    return [
      this.comandoDeCompensacao(
        'CancelarOrcamento',
        'Orçamento fora da revisão vigente',
        orcamentoId
      ),
    ]
  }

  /** O cliente aprovou: aguarda o pagamento. */
  orcamentoAprovado(orcamentoId: string, agora: Date): boolean {
    if (!this.aguarda(PassoDaSaga.APROVACAO) || orcamentoId !== this._dados.orcamentoId) {
      return false
    }
    this.avancar(PassoDaSaga.PAGAMENTO, agora, this.prazos.pagamentoMinutos)
    this.registrar(agora, 'OrcamentoAprovado', orcamentoId)
    return true
  }

  /** Cobrança criada no Mercado Pago: guarda o link para o cliente. */
  cobrancaGerada(dados: { orcamentoId: string; pagamentoId: string; link: string }, agora: Date) {
    if (dados.orcamentoId !== this._dados.orcamentoId) return
    this._dados.pagamentoId = dados.pagamentoId
    this._dados.linkDePagamento = dados.link
    this.registrar(agora, 'CobrancaGerada', dados.pagamentoId)
  }

  /** Pagamento confirmado: reserva as peças e coloca a OS na fila. */
  pagamentoConfirmado(pagamentoId: string, agora: Date): ComandoDaSaga[] {
    if (this.aguarda(PassoDaSaga.PAGAMENTO) && this.pagamentoVigente(pagamentoId)) {
      this._dados.pagamentoId = pagamentoId
      this._compensacoes.push('EstornarPagamento', 'LiberarReservas')
      this.avancar(PassoDaSaga.RESERVA, agora, this.prazos.respostaMinutos)
      this.registrar(agora, 'PagamentoConfirmado', pagamentoId)
      return [{ tipo: 'ReservarPecasEEnfileirar', dados: {} }]
    }
    if (this._dados.pagamentoId === pagamentoId) {
      // Repetida, ou o estorno deste pagamento já foi pedido pelas compensações.
      if (this._estado === EstadoDaSaga.EM_ANDAMENTO) return []
      if (this.previsto('EstornarPagamento') || this.concluida('EstornarPagamento')) return []
    }
    this.registrar(agora, 'PagamentoDescartado', pagamentoId)
    return [
      this.comandoDeCompensacao(
        'EstornarPagamento',
        'Pagamento recebido após o encerramento da OS',
        pagamentoId
      ),
    ]
  }

  /** Peças reservadas e OS na fila: aguarda o mecânico. */
  execucaoEnfileirada(posicaoNaFila: number, agora: Date): ComandoDaSaga[] {
    if (this.aguarda(PassoDaSaga.RESERVA)) {
      this._dados.posicaoNaFila = posicaoNaFila
      // Sem prazo: o reparo depende da fila da oficina.
      this.avancar(PassoDaSaga.EXECUCAO, agora, null)
      this.registrar(agora, 'ExecucaoEnfileirada', `posição ${posicaoNaFila}`)
      return []
    }
    if (this._estado === EstadoDaSaga.EM_ANDAMENTO) return [] // repetida
    // Se a liberação já respondeu, a reserva feita depois dela também precisa sair.
    if (this.previsto('LiberarReservas')) return []
    this.registrar(agora, 'ReservaDescartada')
    return [this.comandoDeCompensacao('LiberarReservas', 'Reserva feita após o encerramento da OS')]
  }

  /** Reparo concluído: a Saga termina com sucesso. */
  execucaoFinalizada(agora: Date): boolean {
    if (!this.aguarda(PassoDaSaga.EXECUCAO)) return false
    this._estado = EstadoDaSaga.CONCLUIDA
    this._compensacoes = []
    this.avancar(PassoDaSaga.ENCERRADA, agora, null)
    this.registrar(agora, 'ExecucaoFinalizada')
    this.encerrar(agora)
    return true
  }

  // ---------------------------------------------------------------------------
  // Decisões da oficina
  // ---------------------------------------------------------------------------

  /**
   * Renegociação: cancela o orçamento vigente e pede uma nova revisão do
   * diagnóstico.
   */
  renegociar(agora: Date): ComandoDaSaga[] {
    if (!this.aguarda(PassoDaSaga.APROVACAO)) {
      throw new RegraDeNegocioViolada(
        'Só é possível renegociar enquanto o orçamento aguarda a decisão do cliente.'
      )
    }
    const orcamentoId = this._dados.orcamentoId!
    this._compensacoes = this._compensacoes.filter((c) => c !== 'CancelarOrcamento')
    delete this._dados.orcamentoId
    delete this._dados.pagamentoId
    delete this._dados.linkDePagamento
    this._revisao += 1
    this.registrar(agora, 'Renegociacao', `revisão ${this._revisao}`)
    return [
      this.comandoDeCompensacao('CancelarOrcamento', 'Orçamento renegociado', orcamentoId),
      ...this.pedirDiagnostico(agora),
    ]
  }

  /** Cancelamento pedido pela oficina antes de o reparo começar. */
  cancelar(motivo: string, agora: Date): ComandoDaSaga[] {
    if (this._estado !== EstadoDaSaga.EM_ANDAMENTO || this.reparoComecou) {
      throw new RegraDeNegocioViolada(
        'A OS só pode ser cancelada antes de entrar na fila de execução.'
      )
    }
    return this.compensar(
      { motivo: motivoDe(motivo, 'Cancelada pela oficina'), desfecho: 'CANCELADA' },
      agora
    )
  }

  // ---------------------------------------------------------------------------
  // Falhas: compensar o que já foi feito
  // ---------------------------------------------------------------------------

  diagnosticoFalhou(motivo: string, agora: Date): ComandoDaSaga[] {
    if (!this.aguarda(PassoDaSaga.DIAGNOSTICO)) return []
    // O diagnóstico não aconteceu: não há o que cancelar no Execução.
    return this.compensar(
      {
        motivo: motivoDe(motivo, 'Diagnóstico não realizado'),
        desfecho: 'CANCELADA',
        descartar: 'CancelarDiagnostico',
      },
      agora
    )
  }

  orcamentoRecusado(orcamentoId: string, motivo: string | undefined, agora: Date): ComandoDaSaga[] {
    if (!this.aguarda(PassoDaSaga.APROVACAO) || orcamentoId !== this._dados.orcamentoId) return []
    return this.compensar(
      {
        motivo: motivoDe(motivo, 'Orçamento recusado pelo cliente'),
        desfecho: 'RECUSADA',
        descartar: 'CancelarOrcamento',
      },
      agora
    )
  }

  orcamentoExpirado(orcamentoId: string, agora: Date): ComandoDaSaga[] {
    if (!this.aguarda(PassoDaSaga.APROVACAO) || orcamentoId !== this._dados.orcamentoId) return []
    return this.compensar(
      {
        motivo: 'Prazo de aprovação do orçamento vencido',
        desfecho: 'CANCELADA',
        descartar: 'CancelarOrcamento',
      },
      agora
    )
  }

  pagamentoRecusado(pagamentoId: string, motivo: string, agora: Date): ComandoDaSaga[] {
    if (!this.aguarda(PassoDaSaga.PAGAMENTO) || !this.pagamentoVigente(pagamentoId)) return []
    return this.compensar(
      { motivo: `Pagamento não concluído (${motivo})`, desfecho: 'CANCELADA' },
      agora
    )
  }

  reservaFalhou(pecas: string[], agora: Date): ComandoDaSaga[] {
    if (!this.aguarda(PassoDaSaga.RESERVA)) return []
    const lista = pecas.length > 0 ? `: ${pecas.join(', ')}` : ''
    // A reserva é tudo ou nada: nenhuma peça ficou reservada.
    return this.compensar(
      {
        motivo: `Peças indisponíveis${lista}`,
        desfecho: 'CANCELADA',
        descartar: 'LiberarReservas',
      },
      agora
    )
  }

  /**
   * Prazo do passo vencido sem resposta. Num passo do caminho feliz, compensa
   * tudo (inclusive o passo que não respondeu, cujas compensações respondem
   * mesmo sem ter o que desfazer). Numa compensação, reenvia o mesmo comando;
   * esgotados os reenvios, a Saga pede ação manual.
   */
  prazoVencido(agora: Date): ComandoDaSaga[] {
    if (!this.venceuEm(agora)) return []
    this.registrarEvento(
      new PrazoDaSagaVencido(
        this.id,
        this._ordemServicoId,
        this._passo,
        this._estado,
        agora.getTime() - this._prazoDoPasso!.getTime(),
        agora
      )
    )
    if (this._estado === EstadoDaSaga.EM_ANDAMENTO) {
      return this.compensar(
        { motivo: `Sem resposta no passo ${this._passo}`, desfecho: 'CANCELADA' },
        agora
      )
    }
    const pendente = this._dados.aguardando!
    const reenvios = (this._dados.reenvios ?? 0) + 1
    if (reenvios > LIMITE_DE_REENVIOS) {
      this.falharNaCompensacao(
        `${pendente} sem resposta após ${LIMITE_DE_REENVIOS} reenvios`,
        agora
      )
      return []
    }
    this._dados.reenvios = reenvios
    this._prazoDoPasso = this.prazoDe(agora, this.prazos.respostaMinutos)
    this.registrar(agora, 'CompensacaoReenviada', pendente)
    return [this.comandoDeCompensacao(pendente, this._motivo ?? 'Compensação')]
  }

  /** Resposta de uma compensação: envia a próxima ou encerra. */
  compensacaoConcluida(tipo: TipoDeCompensacao, agora: Date): ComandoDaSaga[] {
    if (this._estado !== EstadoDaSaga.COMPENSANDO || this._dados.aguardando !== tipo) return []
    this.registrar(agora, 'CompensacaoConcluida', tipo)
    return this.proximaCompensacao(agora)
  }

  /** A compensação não pôde ser feita (ex.: estorno recusado): exige ação manual. */
  falharNaCompensacao(motivo: string, agora: Date): boolean {
    if (this._estado !== EstadoDaSaga.COMPENSANDO) return false
    this._estado = EstadoDaSaga.FALHA_NA_COMPENSACAO
    this._motivo = limitar(
      this._motivo ? `${this._motivo} | falha na compensação: ${motivo}` : motivo
    )
    this._prazoDoPasso = null
    this.registrar(agora, 'FalhaNaCompensacao', motivo)
    this.encerrar(agora)
    return true
  }

  // ---------------------------------------------------------------------------

  private compensar(
    falha: { motivo: string; desfecho: Desfecho; descartar?: TipoDeCompensacao },
    agora: Date
  ): ComandoDaSaga[] {
    if (falha.descartar) {
      this._compensacoes = this._compensacoes.filter((c) => c !== falha.descartar)
    }
    this._estado = EstadoDaSaga.COMPENSANDO
    this._motivo = limitar(falha.motivo)
    this._dados.desfecho = falha.desfecho
    this.registrar(agora, 'CompensacaoIniciada', this._motivo)
    this.registrarEvento(
      new CompensacaoDaSagaIniciada(this.id, this._ordemServicoId, this._passo, this._motivo, agora)
    )
    return this.proximaCompensacao(agora)
  }

  private proximaCompensacao(agora: Date): ComandoDaSaga[] {
    const proxima = this._compensacoes.pop()
    delete this._dados.reenvios
    if (!proxima) {
      delete this._dados.aguardando
      this._estado = EstadoDaSaga.COMPENSADA
      this.avancar(PassoDaSaga.ENCERRADA, agora, null)
      this.registrar(agora, 'SagaCompensada', this._dados.desfecho)
      this.encerrar(agora)
      return []
    }
    this._dados.aguardando = proxima
    this.avancar(PassoDaSaga.COMPENSACAO, agora, this.prazos.respostaMinutos)
    return [this.comandoDeCompensacao(proxima, this._motivo ?? 'Compensação')]
  }

  private comandoDeCompensacao(
    tipo: TipoDeCompensacao,
    motivo: string,
    id?: string
  ): ComandoDaSaga {
    switch (tipo) {
      case 'CancelarOrcamento':
        return { tipo, dados: { orcamentoId: id ?? this._dados.orcamentoId, motivo } }
      case 'EstornarPagamento':
        return { tipo, dados: { pagamentoId: id ?? this._dados.pagamentoId, motivo } }
      default:
        return { tipo, dados: { motivo } }
    }
  }

  private pedirDiagnostico(agora: Date): ComandoDaSaga[] {
    if (!this._compensacoes.includes('CancelarDiagnostico')) {
      this._compensacoes.push('CancelarDiagnostico')
    }
    this.avancar(PassoDaSaga.DIAGNOSTICO, agora, this.prazos.diagnosticoMinutos)
    return [{ tipo: 'IniciarDiagnostico', dados: { revisao: this._revisao } }]
  }

  /** Compensação ainda por enviar ou aguardando resposta. */
  private previsto(tipo: TipoDeCompensacao): boolean {
    return this._compensacoes.includes(tipo) || this._dados.aguardando === tipo
  }

  private concluida(tipo: TipoDeCompensacao): boolean {
    return this._historico.some((r) => r.evento === 'CompensacaoConcluida' && r.detalhe === tipo)
  }

  /** Sem pagamento registrado ainda, aceita o primeiro que chegar do orçamento vigente. */
  private pagamentoVigente(pagamentoId: string): boolean {
    return this._dados.pagamentoId === undefined || this._dados.pagamentoId === pagamentoId
  }

  private aguarda(passo: PassoDaSaga): boolean {
    return this._estado === EstadoDaSaga.EM_ANDAMENTO && this._passo === passo
  }

  private avancar(passo: PassoDaSaga, agora: Date, prazoMinutos: number | null) {
    this._passo = passo
    this._prazoDoPasso = prazoMinutos === null ? null : this.prazoDe(agora, prazoMinutos)
  }

  private prazoDe(agora: Date, minutos: number): Date {
    return new Date(agora.getTime() + minutos * 60_000)
  }

  /** Estado final alcançado: registra a duração total da Saga para a telemetria. */
  private encerrar(agora: Date) {
    this.registrarEvento(
      new SagaEncerrada(
        this.id,
        this._ordemServicoId,
        this._estado,
        this._dados.desfecho ?? null,
        this._motivo ?? null,
        agora.getTime() - this._criadaEm.getTime(),
        agora
      )
    )
  }

  private registrar(agora: Date, evento: string, detalhe?: string) {
    this._historico.push({ em: agora.toISOString(), evento, ...(detalhe ? { detalhe } : {}) })
  }

  venceuEm(agora: Date): boolean {
    return (
      (this._estado === EstadoDaSaga.EM_ANDAMENTO || this._estado === EstadoDaSaga.COMPENSANDO) &&
      this._prazoDoPasso !== null &&
      this._prazoDoPasso.getTime() <= agora.getTime()
    )
  }

  /** Depois de enfileirada, a OS segue até o fim do reparo. */
  get reparoComecou(): boolean {
    return this._passo === PassoDaSaga.EXECUCAO || this._passo === PassoDaSaga.ENCERRADA
  }

  get ordemServicoId() {
    return this._ordemServicoId
  }
  get estado() {
    return this._estado
  }
  get passo() {
    return this._passo
  }
  get prazoDoPasso() {
    return this._prazoDoPasso
  }
  get revisao() {
    return this._revisao
  }
  get dados(): Readonly<DadosDaSaga> {
    return this._dados
  }
  get compensacoes(): ReadonlyArray<TipoDeCompensacao> {
    return this._compensacoes
  }
  get historico(): ReadonlyArray<RegistroDaSaga> {
    return this._historico
  }
  get motivo() {
    return this._motivo
  }
  get criadaEm() {
    return this._criadaEm
  }
  /** Desfecho da OS quando a Saga terminou compensada. */
  get desfecho(): Desfecho | undefined {
    return this._estado === EstadoDaSaga.COMPENSADA ? this._dados.desfecho : undefined
  }
}
