import type { CasoDeUso } from '#shared/use-cases/caso-de-uso'
import { RecursoNaoEncontrado, RegraDeNegocioViolada } from '#shared/entities/erros'
import type { UnidadeDeTrabalho } from '#shared/use-cases/unidade-de-trabalho'
import type { Relogio } from '#shared/use-cases/relogio'
import { PrioridadeOS } from '../entities/objetos-de-valor/prioridade-os.js'
import { OrdemServico } from '../entities/ordem-servico.js'
import { SagaDaOrdem } from '../entities/saga/saga-da-ordem.js'
import type { PortalDeClientes } from './ports/portal-de-clientes.js'
import type { PortalDeVeiculos } from './ports/portal-de-veiculos.js'
import type { RepositorioDeOrdensServico } from './ports/repositorio-de-ordens-servico.js'
import type { RepositorioDeSagas } from './ports/repositorio-de-sagas.js'
import type { EmissorDaSaga } from './saga/comandos.js'
import { paraDTO, type OrdemServicoDTO } from './dtos.js'

export interface EntradaCriarOrdemServico {
  clienteId: string
  veiculoId: string
  descricaoDoProblema?: string | null
  prioridade?: PrioridadeOS
}

/**
 * Abre uma Ordem de Serviço e inicia a sua Saga (ADR 0008): a OS, o estado da
 * Saga e o comando `IniciarDiagnostico` para o Execução Service são gravados
 * na mesma transação. Serviços e peças entram depois, pelo diagnóstico.
 */
export class CriarOrdemServico implements CasoDeUso<EntradaCriarOrdemServico, OrdemServicoDTO> {
  constructor(
    private readonly ordens: RepositorioDeOrdensServico,
    private readonly sagas: RepositorioDeSagas,
    private readonly clientes: PortalDeClientes,
    private readonly veiculos: PortalDeVeiculos,
    private readonly emissor: EmissorDaSaga,
    private readonly unidadeDeTrabalho: UnidadeDeTrabalho,
    private readonly relogio: Relogio
  ) {}

  async executar(entrada: EntradaCriarOrdemServico): Promise<OrdemServicoDTO> {
    const cliente = await this.clientes.obterCliente(entrada.clienteId)
    if (!cliente) {
      throw new RecursoNaoEncontrado('Cliente', entrada.clienteId)
    }

    const veiculo = await this.veiculos.obterVeiculo(entrada.veiculoId)
    if (!veiculo) {
      throw new RecursoNaoEncontrado('Veículo', entrada.veiculoId)
    }
    if (veiculo.clienteId !== cliente.id) {
      throw new RegraDeNegocioViolada('O veículo informado não pertence ao cliente.')
    }

    return this.unidadeDeTrabalho.executar(async () => {
      const ordem = OrdemServico.criar({
        clienteId: cliente.id,
        veiculoId: veiculo.id,
        descricaoDoProblema: entrada.descricaoDoProblema,
        prioridade: entrada.prioridade,
      })
      const { saga, comandos } = SagaDaOrdem.iniciar(ordem.id, this.relogio.agora())

      await this.ordens.salvar(ordem)
      await this.sagas.salvar(saga)
      await this.emissor.enviar(comandos, saga, ordem)
      await this.emissor.registrarMudancas(ordem, saga)
      return paraDTO(ordem)
    })
  }
}
