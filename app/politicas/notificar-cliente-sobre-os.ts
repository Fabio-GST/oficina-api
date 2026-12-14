import type { EventoDeDominio } from '#shared/entities/evento-de-dominio'
import type { ManipuladorDeEvento } from '#shared/use-cases/manipulador-de-evento'
import type { ServicoDeNotificacao } from '#shared/use-cases/servico-de-notificacao'
import type { OrdemServicoAberta } from '#modulos/ordens-servico/entities/eventos/ordem-servico-aberta'
import type { StatusDaOrdemAlterado } from '#modulos/ordens-servico/entities/eventos/status-da-ordem-alterado'
import { StatusOS } from '#modulos/ordens-servico/entities/objetos-de-valor/status-ordem-servico'

export interface DestinatarioDaOrdem {
  nome?: string | null
  email?: string | null
}

/** Resolve o destinatário (cliente) a partir da OS do evento. */
export type BuscarDestinatarioDaOrdem = (
  ordemServicoId: string
) => Promise<DestinatarioDaOrdem | null>

/** Texto do aviso ao cliente para cada status que a OS alcança. */
export const AVISOS_DE_STATUS: Record<StatusOS, string> = {
  [StatusOS.RECEBIDA]: 'Recebemos seu veículo e sua Ordem de Serviço foi aberta.',
  [StatusOS.EM_DIAGNOSTICO]: 'O diagnóstico do seu veículo foi iniciado.',
  [StatusOS.AGUARDANDO_APROVACAO]:
    'Seu orçamento está pronto e aguarda sua aprovação no portal do cliente.',
  [StatusOS.AGUARDANDO_PAGAMENTO]:
    'Orçamento aprovado. O link de pagamento está disponível no portal do cliente.',
  [StatusOS.EM_EXECUCAO]: 'Pagamento confirmado. Seu veículo entrou na fila de execução.',
  [StatusOS.FINALIZADA]: 'O serviço foi concluído. Seu veículo já pode ser retirado.',
  [StatusOS.ENTREGUE]: 'Seu veículo foi entregue. Obrigado pela preferência!',
  [StatusOS.RECUSADA]: 'Registramos a recusa do orçamento. A OS foi encerrada.',
  [StatusOS.CANCELADA]:
    'Sua Ordem de Serviço foi cancelada. Valores pagos, se houver, serão estornados.',
}

abstract class AvisoAoCliente<
  E extends EventoDeDominio & { ordemServicoId: string },
> implements ManipuladorDeEvento<E> {
  abstract readonly evento: string

  constructor(
    private readonly notificacao: ServicoDeNotificacao,
    private readonly buscarDestinatario?: BuscarDestinatarioDaOrdem
  ) {}

  protected abstract mensagemPara(evento: E): string

  async manipular(evento: E): Promise<void> {
    const destinatario = await this.buscarDestinatario?.(evento.ordemServicoId)
    await this.notificacao.notificarCliente(this.mensagemPara(evento), {
      ordemServicoId: evento.ordemServicoId,
      destinatarioEmail: destinatario?.email,
      destinatarioNome: destinatario?.nome,
    })
  }
}

/** Avisa o cliente que a OS foi aberta. */
export class NotificarAberturaDaOS extends AvisoAoCliente<OrdemServicoAberta> {
  readonly evento = 'ordem-servico.aberta'

  protected mensagemPara(): string {
    return AVISOS_DE_STATUS[StatusOS.RECEBIDA]
  }
}

/**
 * Avisa o cliente a cada mudança de status da OS (requisito da Fase 2:
 * atualização de status por e-mail; canal definido por `NOTIFICACAO_DRIVER`).
 */
export class NotificarClienteSobreOS extends AvisoAoCliente<StatusDaOrdemAlterado> {
  readonly evento = 'ordem-servico.status-alterado'

  protected mensagemPara(evento: StatusDaOrdemAlterado): string {
    return AVISOS_DE_STATUS[evento.para]
  }
}
