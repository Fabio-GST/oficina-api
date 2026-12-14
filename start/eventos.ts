/*
|--------------------------------------------------------------------------
| Registro de Manipuladores de Eventos de Domínio (Políticas)
|--------------------------------------------------------------------------
|
| Políticas locais do OS Service. Os agregados registram eventos durante os
| casos de uso; a publicação acontece após o commit (ver
| `coletor-de-eventos.ts`). A coordenação com os outros microsserviços não passa
| por aqui: é a Saga (ADR 0008), por mensagens na caixa de saída.
|
| Mapa evento → política:
|   ordem-servico.aberta          → avisar cliente + telemetria OrdemServicoCriada
|   ordem-servico.status-alterado → avisar cliente + telemetria OrdemServicoMudouStatus
|   saga.encerrada                → telemetria SagaEncerrada
|   saga.compensacao-iniciada     → telemetria SagaCompensacaoIniciada
|   saga.prazo-vencido            → telemetria SagaPrazoVencido
|
*/

import app from '@adonisjs/core/services/app'
import { barramentoDeEventos } from '#shared/frameworks-drivers/eventos/barramento-de-eventos'
import { servicoDeNotificacao } from '#shared/frameworks-drivers/notificacao/fabrica'
import { telemetria } from '#shared/frameworks-drivers/telemetria/fabrica'
import { DetalharOrdem } from '#modulos/ordens-servico/use-cases/consultas'
import { ObterCliente } from '#modulos/clientes/use-cases/obter-cliente'
import {
  NotificarAberturaDaOS,
  NotificarClienteSobreOS,
} from '#politicas/notificar-cliente-sobre-os'
import {
  RegistrarCriacaoDaOS,
  RegistrarMudancaDeStatusDaOS,
} from '#politicas/registrar-telemetria-da-os'
import {
  RegistrarCompensacaoDaSaga,
  RegistrarEncerramentoDaSaga,
  RegistrarPrazoVencidoDaSaga,
} from '#politicas/registrar-telemetria-da-saga'

const detalharOrdem = async (id: string) => {
  const casoDeUso = await app.container.make(DetalharOrdem)
  return casoDeUso.executar(id)
}

/** Resolve o destinatário das notificações (cliente da OS), tolerante a falhas. */
const destinatarioDaOrdem = async (ordemId: string) => {
  try {
    const ordem = await detalharOrdem(ordemId)
    const obterCliente = await app.container.make(ObterCliente)
    const cliente = await obterCliente.executar(ordem.clienteId)
    return { nome: cliente.nome, email: cliente.email }
  } catch {
    return null
  }
}

barramentoDeEventos.registrar(new NotificarAberturaDaOS(servicoDeNotificacao, destinatarioDaOrdem))
barramentoDeEventos.registrar(
  new NotificarClienteSobreOS(servicoDeNotificacao, destinatarioDaOrdem)
)

// Observabilidade (RFC 0004): eventos de negócio para os dashboards do New
// Relic. Volume diário de OS e tempo por status (derivado do histórico).
barramentoDeEventos.registrar(new RegistrarCriacaoDaOS(telemetria))
barramentoDeEventos.registrar(new RegistrarMudancaDeStatusDaOS(detalharOrdem, telemetria))

// Saga (etapa 8): duração e desfecho, compensações por passo e prazos vencidos.
barramentoDeEventos.registrar(new RegistrarEncerramentoDaSaga(telemetria))
barramentoDeEventos.registrar(new RegistrarCompensacaoDaSaga(telemetria))
barramentoDeEventos.registrar(new RegistrarPrazoVencidoDaSaga(telemetria))
