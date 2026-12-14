import type { CasoDeUso } from '#shared/use-cases/caso-de-uso'
import { RecursoNaoEncontrado } from '#shared/entities/erros'
import { coletarEventosDe } from '#shared/use-cases/coletor-de-eventos'
import type { CaixaDeSaida } from '#shared/use-cases/caixa-de-saida'
import { criarMensagem } from '#shared/use-cases/mensagem'
import type { UnidadeDeTrabalho } from '#shared/use-cases/unidade-de-trabalho'
import type { RepositorioDeOrdensServico } from './ports/repositorio-de-ordens-servico.js'
import type { RepositorioDeSagas } from './ports/repositorio-de-sagas.js'
import { paraDTO, type OrdemServicoDTO } from './dtos.js'

/**
 * Entrega do veículo ao cliente (FINALIZADA → ENTREGUE). Fora da Saga, que
 * termina com a execução finalizada; a mudança de status ainda é publicada
 * para os outros serviços.
 */
export class EntregarVeiculo implements CasoDeUso<string, OrdemServicoDTO> {
  constructor(
    private readonly ordens: RepositorioDeOrdensServico,
    private readonly sagas: RepositorioDeSagas,
    private readonly caixa: CaixaDeSaida,
    private readonly unidadeDeTrabalho: UnidadeDeTrabalho
  ) {}

  async executar(ordemId: string): Promise<OrdemServicoDTO> {
    return this.unidadeDeTrabalho.executar(async () => {
      const ordem = await this.ordens.buscarPorId(ordemId)
      if (!ordem) {
        throw new RecursoNaoEncontrado('Ordem de Serviço', ordemId)
      }
      const anterior = ordem.status.valor
      ordem.entregar()
      await this.ordens.salvar(ordem)

      const saga = await this.sagas.buscarPorOrdem(ordemId)
      if (saga) {
        await this.caixa.registrar(
          criarMensagem(
            'StatusDaOrdemServicoAlterado',
            { sagaId: saga.id, ordemServicoId: ordemId },
            { statusAnterior: anterior, statusAtual: ordem.status.valor }
          )
        )
      }
      await coletarEventosDe(ordem)
      return paraDTO(ordem)
    })
  }
}
