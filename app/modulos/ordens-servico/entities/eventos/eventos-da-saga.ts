import type { EventoDeDominio } from '#shared/entities/evento-de-dominio'

/**
 * Eventos de domínio da Saga (ADR 0008). Ficam dentro do OS Service: alimentam
 * a telemetria (duração e desfecho das Sagas, compensações e prazos vencidos)
 * depois do commit, sem virar mensagem para os outros serviços.
 */

/** A Saga chegou a um estado final: concluída, compensada ou com falha na compensação. */
export class SagaEncerrada implements EventoDeDominio {
  readonly nome = 'saga.encerrada'

  constructor(
    readonly sagaId: string,
    readonly ordemServicoId: string,
    readonly estado: string,
    readonly desfecho: string | null,
    readonly motivo: string | null,
    readonly duracaoMs: number,
    readonly ocorridoEm: Date
  ) {}
}

/** Um passo falhou e a Saga começou a desfazer o que já foi feito. */
export class CompensacaoDaSagaIniciada implements EventoDeDominio {
  readonly nome = 'saga.compensacao-iniciada'

  constructor(
    readonly sagaId: string,
    readonly ordemServicoId: string,
    readonly passo: string,
    readonly motivo: string,
    readonly ocorridoEm: Date
  ) {}
}

/** O passo da Saga ficou sem resposta até o prazo (Saga parada). */
export class PrazoDaSagaVencido implements EventoDeDominio {
  readonly nome = 'saga.prazo-vencido'

  constructor(
    readonly sagaId: string,
    readonly ordemServicoId: string,
    readonly passo: string,
    readonly estado: string,
    readonly atrasoMs: number,
    readonly ocorridoEm: Date
  ) {}
}
