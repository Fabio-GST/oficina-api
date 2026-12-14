import type { ManipuladorDeEvento } from '#shared/use-cases/manipulador-de-evento'
import type { Telemetria } from '#shared/use-cases/telemetria'
import type { OrdemServicoAberta } from '#modulos/ordens-servico/entities/eventos/ordem-servico-aberta'
import type { StatusDaOrdemAlterado } from '#modulos/ordens-servico/entities/eventos/status-da-ordem-alterado'
import type { OrdemServicoDTO } from '#modulos/ordens-servico/use-cases/dtos'

type ObterOrdem = (ordemId: string) => Promise<OrdemServicoDTO>

/**
 * Política de observabilidade: ao abrir uma OS, registra o evento
 * `OrdemServicoCriada` — base do painel "volume diário de OS" (RFC 0004).
 */
export class RegistrarCriacaoDaOS implements ManipuladorDeEvento<OrdemServicoAberta> {
  readonly evento = 'ordem-servico.aberta'

  constructor(private readonly telemetria: Telemetria) {}

  async manipular(evento: OrdemServicoAberta): Promise<void> {
    this.telemetria.registrarEvento('OrdemServicoCriada', {
      ordemServicoId: evento.ordemServicoId,
      clienteId: evento.clienteId,
      veiculoId: evento.veiculoId,
    })
  }
}

/**
 * Política de observabilidade: a cada transição de status da OS registra
 * `OrdemServicoMudouStatus { de, para, duracaoMs }`. `duracaoMs` é o tempo que
 * a OS passou no status `de`, derivado do histórico (`historico_status_os`) —
 * base do painel "tempo médio por status".
 */
export class RegistrarMudancaDeStatusDaOS implements ManipuladorDeEvento<StatusDaOrdemAlterado> {
  readonly evento = 'ordem-servico.status-alterado'

  constructor(
    private readonly obterOrdem: ObterOrdem,
    private readonly telemetria: Telemetria
  ) {}

  async manipular(evento: StatusDaOrdemAlterado): Promise<void> {
    const ordem = await this.obterOrdem(evento.ordemServicoId)
    const historico = ordem.historico
    // A transição deste evento é a última entrada com o status de destino;
    // várias transições podem chegar juntas, depois de um mesmo commit.
    const indice = historico.findLastIndex((registro) => registro.status === evento.para)
    const anterior = historico[indice - 1]
    const atual = historico[indice]
    const duracaoMs =
      anterior && atual ? Date.parse(atual.ocorridoEm) - Date.parse(anterior.ocorridoEm) : 0

    this.telemetria.registrarEvento('OrdemServicoMudouStatus', {
      ordemServicoId: ordem.id,
      de: evento.de,
      para: evento.para,
      duracaoMs: Number.isFinite(duracaoMs) ? Math.max(0, duracaoMs) : 0,
    })
  }
}
