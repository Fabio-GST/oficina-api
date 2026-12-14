import type { EventoDeDominio } from '#shared/entities/evento-de-dominio'
import type { StatusOS } from '../objetos-de-valor/status-ordem-servico.js'

/**
 * Disparado a cada mudança de status da OS. Alimenta os avisos ao cliente e a
 * telemetria (tempo em cada status); a versão de integração entre serviços é
 * a mensagem `StatusDaOrdemServicoAlterado` (contratos da Saga).
 */
export class StatusDaOrdemAlterado implements EventoDeDominio {
  readonly nome = 'ordem-servico.status-alterado'
  readonly ocorridoEm = new Date()

  constructor(
    readonly ordemServicoId: string,
    readonly de: StatusOS,
    readonly para: StatusOS
  ) {}
}
