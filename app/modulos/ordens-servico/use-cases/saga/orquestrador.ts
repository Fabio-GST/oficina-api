import { RecursoNaoEncontrado } from '#shared/entities/erros'
import { Dinheiro } from '#shared/entities/objetos-de-valor/dinheiro'
import type { Mensagem } from '#shared/use-cases/mensagem'
import type { Relogio } from '#shared/use-cases/relogio'
import type { RegistroDeFalhas } from '#shared/use-cases/registro-de-falhas'
import type { UnidadeDeTrabalho } from '#shared/use-cases/unidade-de-trabalho'
import { ConflitoDeConcorrencia } from '#shared/use-cases/conflito-de-concorrencia'
import type { OrdemServico } from '../../entities/ordem-servico.js'
import {
  EstadoDaSaga,
  PassoDaSaga,
  type ComandoDaSaga,
  type SagaDaOrdem,
} from '../../entities/saga/saga-da-ordem.js'
import { StatusOS } from '../../entities/objetos-de-valor/status-ordem-servico.js'
import type { ItemDeContrato } from '#shared/use-cases/mensagem'
import type { RepositorioDeOrdensServico } from '../ports/repositorio-de-ordens-servico.js'
import type { RepositorioDeSagas } from '../ports/repositorio-de-sagas.js'
import type { EmissorDaSaga } from './comandos.js'

/** Eventos dos outros serviços que movem a Saga (assinatura da fila do OS). */
export const EVENTOS_DA_SAGA = [
  'DiagnosticoIniciado',
  'DiagnosticoConcluido',
  'DiagnosticoFalhou',
  'DiagnosticoCancelado',
  'OrcamentoGerado',
  'OrcamentoAprovado',
  'OrcamentoRecusado',
  'OrcamentoExpirado',
  'OrcamentoCancelado',
  'CobrancaGerada',
  'PagamentoConfirmado',
  'PagamentoRecusado',
  'PagamentoEstornado',
  'EstornoFalhou',
  'ExecucaoEnfileirada',
  'ReservaDePecasFalhou',
  'ExecucaoIniciada',
  'ExecucaoFinalizada',
  'ReservasLiberadas',
] as const

/**
 * Leva a OS ao desfecho da Saga compensada. A OS só muda de status quando todas
 * as compensações responderam, então até lá o cliente vê o último status.
 */
function aplicarDesfecho(saga: SagaDaOrdem, ordem: OrdemServico): void {
  if (saga.desfecho === 'RECUSADA' && ordem.status.valor === StatusOS.AGUARDANDO_APROVACAO) {
    ordem.recusar()
  } else if (saga.desfecho && ordem.podeSerCancelada) {
    ordem.cancelar()
  }
}

/** Carrega a Saga e a OS e grava as duas, com as mensagens, na mesma transação. */
abstract class PassoDoOrquestrador {
  constructor(
    protected readonly sagas: RepositorioDeSagas,
    protected readonly ordens: RepositorioDeOrdensServico,
    protected readonly emissor: EmissorDaSaga,
    protected readonly unidadeDeTrabalho: UnidadeDeTrabalho,
    protected readonly relogio: Relogio
  ) {}

  protected async concluir(
    saga: SagaDaOrdem,
    ordem: OrdemServico,
    comandos: ComandoDaSaga[],
    causadaPor?: string
  ): Promise<void> {
    aplicarDesfecho(saga, ordem)
    await this.emissor.enviar(comandos, saga, ordem, causadaPor)
    await this.sagas.salvar(saga)
    await this.ordens.salvar(ordem)
    await this.emissor.registrarMudancas(ordem, saga, causadaPor)
  }

  protected async ordemDa(saga: SagaDaOrdem): Promise<OrdemServico> {
    const ordem = await this.ordens.buscarPorId(saga.ordemServicoId)
    /* c8 ignore next 3 -- a Saga é apagada junto com a OS (chave estrangeira) */
    if (!ordem) {
      throw new RecursoNaoEncontrado('Ordem de Serviço', saga.ordemServicoId)
    }
    return ordem
  }
}

type Dados = Record<string, any>

/**
 * O orquestrador reagindo às respostas dos outros serviços. Cada evento é
 * entregue a `SagaDaOrdem`, que decide o próximo comando; a OS acompanha o
 * andamento. Evento de uma Saga desconhecida é registrado e descartado.
 */
export class ReagirAoEventoDaSaga extends PassoDoOrquestrador {
  constructor(
    sagas: RepositorioDeSagas,
    ordens: RepositorioDeOrdensServico,
    emissor: EmissorDaSaga,
    unidadeDeTrabalho: UnidadeDeTrabalho,
    relogio: Relogio,
    private readonly falhas: RegistroDeFalhas
  ) {
    super(sagas, ordens, emissor, unidadeDeTrabalho, relogio)
  }

  async executar(mensagem: Mensagem): Promise<void> {
    await this.unidadeDeTrabalho.executar(async () => {
      const saga = await this.sagas.buscarPorId(mensagem.sagaId)
      if (!saga) {
        this.falhas.registrar('Evento de uma Saga desconhecida', null, {
          mensagemId: mensagem.id,
          tipo: mensagem.tipo,
          sagaId: mensagem.sagaId,
        })
        return
      }
      const ordem = await this.ordemDa(saga)
      const comandos = this.reagir(saga, ordem, mensagem.tipo, mensagem.dados as Dados)
      await this.concluir(saga, ordem, comandos, mensagem.id)
    })
  }

  private reagir(saga: SagaDaOrdem, ordem: OrdemServico, tipo: string, dados: Dados) {
    const agora = this.relogio.agora()
    const passoAnterior = saga.passo
    const avancou = (de: PassoDaSaga, para: PassoDaSaga) =>
      passoAnterior === de && saga.passo === para

    switch (tipo) {
      case 'DiagnosticoIniciado':
        if (
          dados.revisao === saga.revisao &&
          saga.estado === EstadoDaSaga.EM_ANDAMENTO &&
          ordem.status.valor === StatusOS.RECEBIDA
        ) {
          ordem.iniciarDiagnostico()
        }
        return []

      case 'DiagnosticoConcluido': {
        const comandos = saga.diagnosticoConcluido(dados.revisao, agora)
        if (comandos.length > 0) {
          // A fila não garante ordem: o "iniciado" pode chegar depois.
          if (ordem.status.valor === StatusOS.RECEBIDA) ordem.iniciarDiagnostico()
          ordem.registrarDiagnostico(
            (dados.itens as ItemDeContrato[]).map((item) => ({
              tipo: item.tipo,
              referenciaId: item.referenciaId,
              descricao: item.descricao,
              precoUnitario: Dinheiro.deCentavos(item.precoUnitarioCentavos),
              quantidade: item.quantidade,
            }))
          )
        }
        return comandos
      }

      case 'DiagnosticoFalhou':
        return saga.diagnosticoFalhou(dados.motivo, agora)

      case 'OrcamentoGerado': {
        const comandos = saga.orcamentoGerado(dados.orcamentoId, dados.revisao, agora)
        if (avancou(PassoDaSaga.ORCAMENTO, PassoDaSaga.APROVACAO)) ordem.aguardarAprovacao()
        return comandos
      }

      case 'OrcamentoAprovado':
        if (saga.orcamentoAprovado(dados.orcamentoId, agora)) ordem.aguardarPagamento()
        return []

      case 'OrcamentoRecusado':
        return saga.orcamentoRecusado(dados.orcamentoId, dados.motivo, agora)

      case 'OrcamentoExpirado':
        return saga.orcamentoExpirado(dados.orcamentoId, agora)

      case 'CobrancaGerada':
        saga.cobrancaGerada(
          {
            orcamentoId: dados.orcamentoId,
            pagamentoId: dados.pagamentoId,
            link: dados.linkDePagamento,
          },
          agora
        )
        return []

      case 'PagamentoConfirmado':
        return saga.pagamentoConfirmado(dados.pagamentoId, agora)

      case 'PagamentoRecusado':
        return saga.pagamentoRecusado(dados.pagamentoId, dados.motivo, agora)

      case 'ExecucaoEnfileirada': {
        const comandos = saga.execucaoEnfileirada(dados.posicaoNaFila, agora)
        if (avancou(PassoDaSaga.RESERVA, PassoDaSaga.EXECUCAO)) ordem.iniciarExecucao()
        return comandos
      }

      case 'ReservaDePecasFalhou':
        return saga.reservaFalhou(
          (dados.pecasIndisponiveis as { descricao: string }[]).map((p) => p.descricao),
          agora
        )

      case 'ExecucaoFinalizada':
        if (saga.execucaoFinalizada(agora)) ordem.finalizar()
        return []

      case 'DiagnosticoCancelado':
        return saga.compensacaoConcluida('CancelarDiagnostico', agora)
      case 'OrcamentoCancelado':
        return saga.compensacaoConcluida('CancelarOrcamento', agora)
      case 'PagamentoEstornado':
        return saga.compensacaoConcluida('EstornarPagamento', agora)
      case 'ReservasLiberadas':
        return saga.compensacaoConcluida('LiberarReservas', agora)

      case 'EstornoFalhou':
        // Exige ação manual em qualquer caso: na compensação da Saga ou no
        // estorno de um pagamento que chegou atrasado.
        saga.falharNaCompensacao(
          `Estorno do pagamento ${dados.pagamentoId}: ${dados.motivo}`,
          agora
        )
        this.falhas.registrar('Estorno recusado: devolver o pagamento manualmente', null, {
          ordemServicoId: saga.ordemServicoId,
          pagamentoId: dados.pagamentoId,
          motivo: dados.motivo,
        })
        return []

      // ExecucaoIniciada: só informativo; a OS já está EM_EXECUCAO.
      default:
        return []
    }
  }
}

/** A oficina pede uma nova revisão do diagnóstico enquanto o cliente decide. */
export class RenegociarOrdemServico extends PassoDoOrquestrador {
  async executar(ordemId: string): Promise<void> {
    await this.unidadeDeTrabalho.executar(async () => {
      const saga = await this.sagaDaOrdem(ordemId)
      const ordem = await this.ordemDa(saga)
      const comandos = saga.renegociar(this.relogio.agora())
      ordem.renegociar()
      await this.concluir(saga, ordem, comandos)
    })
  }

  protected async sagaDaOrdem(ordemId: string): Promise<SagaDaOrdem> {
    const saga = await this.sagas.buscarPorOrdem(ordemId)
    if (!saga) throw new RecursoNaoEncontrado('Ordem de Serviço', ordemId)
    return saga
  }
}

/** A oficina cancela a OS antes do reparo: a Saga desfaz o que já foi feito. */
export class CancelarOrdemServico extends RenegociarOrdemServico {
  async executar(ordemId: string, motivo = ''): Promise<void> {
    await this.unidadeDeTrabalho.executar(async () => {
      const saga = await this.sagaDaOrdem(ordemId)
      const ordem = await this.ordemDa(saga)
      const comandos = saga.cancelar(motivo, this.relogio.agora())
      await this.concluir(saga, ordem, comandos)
    })
  }
}

/**
 * Laço de prazos: cada Saga com o passo vencido é tratada na sua própria
 * transação. Uma Saga alterada ao mesmo tempo por um evento é deixada para a
 * próxima rodada.
 */
export class VerificarPrazosDaSaga extends PassoDoOrquestrador {
  async executar(limite = 50): Promise<number> {
    const vencidas = await this.sagas.vencidas(this.relogio.agora(), limite)
    let tratadas = 0
    for (const { id } of vencidas) {
      try {
        const tratou = await this.unidadeDeTrabalho.executar(async () => {
          const saga = await this.sagas.buscarPorId(id)
          const agora = this.relogio.agora()
          if (!saga || !saga.venceuEm(agora)) return false
          const ordem = await this.ordemDa(saga)
          await this.concluir(saga, ordem, saga.prazoVencido(agora))
          return true
        })
        if (tratou) tratadas++
      } catch (erro) {
        if (!(erro instanceof ConflitoDeConcorrencia)) throw erro
      }
    }
    return tratadas
  }
}
