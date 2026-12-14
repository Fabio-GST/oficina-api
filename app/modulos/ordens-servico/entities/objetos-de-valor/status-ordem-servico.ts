import { ObjetoDeValor } from '#shared/entities/objeto-de-valor'
import { ErroDeValidacao, RegraDeNegocioViolada } from '#shared/entities/erros'

/** Estados possíveis de uma Ordem de Serviço (Linguagem Ubíqua do negócio). */
export enum StatusOS {
  RECEBIDA = 'RECEBIDA',
  EM_DIAGNOSTICO = 'EM_DIAGNOSTICO',
  AGUARDANDO_APROVACAO = 'AGUARDANDO_APROVACAO',
  AGUARDANDO_PAGAMENTO = 'AGUARDANDO_PAGAMENTO',
  EM_EXECUCAO = 'EM_EXECUCAO',
  FINALIZADA = 'FINALIZADA',
  ENTREGUE = 'ENTREGUE',
  RECUSADA = 'RECUSADA',
  CANCELADA = 'CANCELADA',
}

/**
 * Transições válidas entre estados (ADR 0008). O ciclo é conduzido pela Saga:
 * diagnóstico (Execução), orçamento e pagamento (Billing), reserva e reparo
 * (Execução). A partir de AGUARDANDO_APROVACAO há recusa (→ RECUSADA) e
 * renegociação (→ EM_DIAGNOSTICO, nova revisão do diagnóstico). Antes do reparo
 * começar a OS pode ser CANCELADA, como resultado de uma compensação.
 */
const TRANSICOES: Record<StatusOS, StatusOS[]> = {
  [StatusOS.RECEBIDA]: [StatusOS.EM_DIAGNOSTICO, StatusOS.CANCELADA],
  [StatusOS.EM_DIAGNOSTICO]: [StatusOS.AGUARDANDO_APROVACAO, StatusOS.CANCELADA],
  [StatusOS.AGUARDANDO_APROVACAO]: [
    StatusOS.AGUARDANDO_PAGAMENTO,
    StatusOS.RECUSADA,
    StatusOS.EM_DIAGNOSTICO,
    StatusOS.CANCELADA,
  ],
  [StatusOS.AGUARDANDO_PAGAMENTO]: [StatusOS.EM_EXECUCAO, StatusOS.CANCELADA],
  [StatusOS.EM_EXECUCAO]: [StatusOS.FINALIZADA],
  [StatusOS.FINALIZADA]: [StatusOS.ENTREGUE],
  [StatusOS.ENTREGUE]: [],
  [StatusOS.RECUSADA]: [],
  [StatusOS.CANCELADA]: [],
}

/**
 * Prioridade de exibição na fila da oficina (menor = mais urgente):
 * Em Execução > Aguardando Pagamento > Aguardando Aprovação > Diagnóstico >
 * Recebida. Estados terminais (Finalizada, Entregue, Recusada, Cancelada) ficam
 * fora da fila.
 */
const PRIORIDADE_NA_FILA: Partial<Record<StatusOS, number>> = {
  [StatusOS.EM_EXECUCAO]: 0,
  [StatusOS.AGUARDANDO_PAGAMENTO]: 1,
  [StatusOS.AGUARDANDO_APROVACAO]: 2,
  [StatusOS.EM_DIAGNOSTICO]: 3,
  [StatusOS.RECEBIDA]: 4,
}

interface PropsStatus {
  valor: StatusOS
}

/**
 * Status da Ordem de Serviço como Objeto de Valor, encapsulando a máquina de
 * estados: apenas transições previstas são permitidas.
 */
export class StatusOrdemServico extends ObjetoDeValor<PropsStatus> {
  private constructor(props: PropsStatus) {
    super(props)
  }

  static criar(valor: StatusOS): StatusOrdemServico {
    if (!Object.values(StatusOS).includes(valor)) {
      throw new ErroDeValidacao(`Status de OS inválido: ${valor}`)
    }
    return new StatusOrdemServico({ valor })
  }

  static inicial(): StatusOrdemServico {
    return new StatusOrdemServico({ valor: StatusOS.RECEBIDA })
  }

  get valor(): StatusOS {
    return this.props.valor
  }

  /** Posição do status na fila da oficina, ou `null` se está fora dela. */
  static prioridadeNaFila(valor: StatusOS): number | null {
    return PRIORIDADE_NA_FILA[valor] ?? null
  }

  podeTransitarPara(novo: StatusOS): boolean {
    return TRANSICOES[this.props.valor].includes(novo)
  }

  /** Retorna o novo status ou lança caso a transição não seja permitida. */
  transitarPara(novo: StatusOS): StatusOrdemServico {
    if (!this.podeTransitarPara(novo)) {
      throw new RegraDeNegocioViolada(
        `Transição de status inválida: ${this.props.valor} → ${novo}.`
      )
    }
    return StatusOrdemServico.criar(novo)
  }
}
