import type { ManipuladorDeEvento } from '#shared/use-cases/manipulador-de-evento'
import type { Telemetria } from '#shared/use-cases/telemetria'
import type {
  CompensacaoDaSagaIniciada,
  PrazoDaSagaVencido,
  SagaEncerrada,
} from '#modulos/ordens-servico/entities/eventos/eventos-da-saga'

/**
 * Políticas de observabilidade da Saga (etapa 8): transformam os eventos de
 * domínio da Saga em eventos de negócio do New Relic, base do painel da Saga e
 * dos alertas de compensação com falha e de Saga parada.
 */

/** `SagaEncerrada { estado, desfecho, motivo, duracaoMs }`: duração e desfecho de cada Saga. */
export class RegistrarEncerramentoDaSaga implements ManipuladorDeEvento<SagaEncerrada> {
  readonly evento = 'saga.encerrada'

  constructor(private readonly telemetria: Telemetria) {}

  async manipular(evento: SagaEncerrada): Promise<void> {
    this.telemetria.registrarEvento('SagaEncerrada', {
      sagaId: evento.sagaId,
      ordemServicoId: evento.ordemServicoId,
      estado: evento.estado,
      desfecho: evento.desfecho ?? '',
      motivo: evento.motivo ?? '',
      duracaoMs: evento.duracaoMs,
    })
  }
}

/** `SagaCompensacaoIniciada { passo, motivo }`: em que passo as Sagas falham. */
export class RegistrarCompensacaoDaSaga implements ManipuladorDeEvento<CompensacaoDaSagaIniciada> {
  readonly evento = 'saga.compensacao-iniciada'

  constructor(private readonly telemetria: Telemetria) {}

  async manipular(evento: CompensacaoDaSagaIniciada): Promise<void> {
    this.telemetria.registrarEvento('SagaCompensacaoIniciada', {
      sagaId: evento.sagaId,
      ordemServicoId: evento.ordemServicoId,
      passo: evento.passo,
      motivo: evento.motivo,
    })
  }
}

/** `SagaPrazoVencido { passo, estado, atrasoMs }`: um serviço não respondeu a tempo. */
export class RegistrarPrazoVencidoDaSaga implements ManipuladorDeEvento<PrazoDaSagaVencido> {
  readonly evento = 'saga.prazo-vencido'

  constructor(private readonly telemetria: Telemetria) {}

  async manipular(evento: PrazoDaSagaVencido): Promise<void> {
    this.telemetria.registrarEvento('SagaPrazoVencido', {
      sagaId: evento.sagaId,
      ordemServicoId: evento.ordemServicoId,
      passo: evento.passo,
      estado: evento.estado,
      atrasoMs: evento.atrasoMs,
    })
  }
}
