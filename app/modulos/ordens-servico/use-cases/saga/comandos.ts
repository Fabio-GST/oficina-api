import { RegraDeNegocioViolada } from '#shared/entities/erros'
import type { CaixaDeSaida } from '#shared/use-cases/caixa-de-saida'
import { publicarEventos } from '#shared/use-cases/coletor-de-eventos'
import { criarMensagem, type ContextoDaSaga, type ItemDeContrato } from '#shared/use-cases/mensagem'
import type { OrdemServico } from '../../entities/ordem-servico.js'
import type { ComandoDaSaga, SagaDaOrdem } from '../../entities/saga/saga-da-ordem.js'
import { OrdemServicoAberta } from '../../entities/eventos/ordem-servico-aberta.js'
import { StatusDaOrdemAlterado } from '../../entities/eventos/status-da-ordem-alterado.js'
import { StatusOS } from '../../entities/objetos-de-valor/status-ordem-servico.js'
import type { PortalDeClientes } from '../ports/portal-de-clientes.js'
import type { PortalDeVeiculos } from '../ports/portal-de-veiculos.js'

/** Itens da OS no formato dos contratos (valores em centavos). */
export function itensDeContrato(ordem: OrdemServico): ItemDeContrato[] {
  return ordem.itens.map((item) => ({
    tipo: item.tipo,
    referenciaId: item.referenciaId,
    descricao: item.descricao,
    precoUnitarioCentavos: item.precoUnitario.centavos,
    quantidade: item.quantidade,
  }))
}

/**
 * Converte as decisões da Saga e as mudanças da OS em mensagens na caixa de
 * saída, dentro da transação em curso (ADR 0010).
 *
 * - Comandos: a Saga diz o tipo e o que ela sabe; aqui entram os dados da OS,
 *   do cliente e do veículo que cada destinatário precisa.
 * - Eventos de integração: `OrdemServicoAberta`, `StatusDaOrdemServicoAlterado`
 *   e `OrdemServicoCancelada`, derivados dos eventos de domínio da OS. Os
 *   eventos de domínio seguem para as políticas locais (avisos e telemetria)
 *   depois do commit.
 */
export class EmissorDaSaga {
  constructor(
    private readonly caixa: CaixaDeSaida,
    private readonly clientes: PortalDeClientes,
    private readonly veiculos: PortalDeVeiculos
  ) {}

  async enviar(
    comandos: ComandoDaSaga[],
    saga: SagaDaOrdem,
    ordem: OrdemServico,
    causadaPor?: string
  ): Promise<void> {
    const contexto = this.contexto(saga, causadaPor)
    for (const comando of comandos) {
      const dados = await this.completar(comando, ordem)
      await this.caixa.registrar(criarMensagem(comando.tipo, contexto, dados))
    }
  }

  /**
   * Publica as mudanças da OS (integração) e encaminha os eventos de domínio da
   * OS e da Saga às políticas locais.
   */
  async registrarMudancas(ordem: OrdemServico, saga: SagaDaOrdem, causadaPor?: string) {
    const contexto = this.contexto(saga, causadaPor)
    const eventos = ordem.extrairEventos()
    for (const evento of eventos) {
      if (evento instanceof OrdemServicoAberta) {
        await this.caixa.registrar(
          criarMensagem('OrdemServicoAberta', contexto, {
            clienteId: evento.clienteId,
            veiculoId: evento.veiculoId,
          })
        )
      }
      if (evento instanceof StatusDaOrdemAlterado) {
        await this.caixa.registrar(
          criarMensagem('StatusDaOrdemServicoAlterado', contexto, {
            statusAnterior: evento.de,
            statusAtual: evento.para,
          })
        )
        if (evento.para === StatusOS.CANCELADA) {
          await this.caixa.registrar(
            criarMensagem('OrdemServicoCancelada', contexto, {
              motivo: saga.motivo ?? 'OS cancelada',
            })
          )
        }
      }
    }
    await publicarEventos([...eventos, ...saga.extrairEventos()])
  }

  private contexto(saga: SagaDaOrdem, causadaPor?: string): ContextoDaSaga {
    return { sagaId: saga.id, ordemServicoId: saga.ordemServicoId, causadaPor }
  }

  private async completar(comando: ComandoDaSaga, ordem: OrdemServico): Promise<object> {
    switch (comando.tipo) {
      case 'IniciarDiagnostico': {
        const veiculo = await this.veiculos.obterVeiculo(ordem.veiculoId)
        if (!veiculo) {
          throw new RegraDeNegocioViolada('O veículo da OS não existe mais.')
        }
        return {
          ...comando.dados,
          prioridade: ordem.prioridade,
          descricaoDoProblema: ordem.descricaoDoProblema,
          veiculo: {
            placa: veiculo.placa,
            marca: veiculo.marca,
            modelo: veiculo.modelo,
            ano: veiculo.ano,
          },
        }
      }
      case 'GerarOrcamento': {
        const cliente = await this.clientes.obterCliente(ordem.clienteId)
        if (!cliente) {
          throw new RegraDeNegocioViolada('O cliente da OS não existe mais.')
        }
        return {
          ...comando.dados,
          cliente: {
            id: cliente.id,
            nome: cliente.nome,
            ...(cliente.email ? { email: cliente.email } : {}),
          },
          itens: itensDeContrato(ordem),
        }
      }
      case 'ReservarPecasEEnfileirar':
        return { prioridade: ordem.prioridade, itens: itensDeContrato(ordem) }
      default:
        return comando.dados
    }
  }
}
