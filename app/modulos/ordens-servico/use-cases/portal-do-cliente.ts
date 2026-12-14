import type { CasoDeUso } from '#shared/use-cases/caso-de-uso'
import { RecursoNaoEncontrado } from '#shared/entities/erros'
import type { RepositorioDeOrdensServico } from './ports/repositorio-de-ordens-servico.js'
import type { RepositorioDeSagas } from './ports/repositorio-de-sagas.js'
import { paraDTO, type OrdemServicoDTO } from './dtos.js'

/**
 * Casos de uso do **portal do cliente**: o portador é um cliente autenticado
 * por CPF (JWT emitido pela Function Serverless, `papel: 'cliente'`,
 * `sub` = id do cliente). Todo acesso é restrito às ordens do próprio cliente;
 * uma OS de outro cliente responde 404, sem revelar que existe.
 *
 * Na Fase 4 a decisão sobre o orçamento é tomada no Billing Service
 * (`/billing/me/budgets/:id/approval`); aqui o cliente acompanha a OS e
 * encontra o orçamento e o link de pagamento vigentes.
 */
export interface EntradaDoCliente {
  clienteId: string
  ordemId: string
}

/** O que o cliente vê do andamento da Saga: nada de compensações internas. */
export interface OrdemDoClienteDTO extends OrdemServicoDTO {
  orcamentoId: string | null
  linkDePagamento: string | null
  posicaoNaFila: number | null
  motivoDoEncerramento: string | null
}

/** Lista as OS do cliente autenticado (todas, inclusive finalizadas), mais recentes primeiro. */
export class ListarMinhasOrdens implements CasoDeUso<string, OrdemServicoDTO[]> {
  constructor(private readonly ordens: RepositorioDeOrdensServico) {}

  async executar(clienteId: string): Promise<OrdemServicoDTO[]> {
    const ordens = await this.ordens.listarPorCliente(clienteId)
    return ordens.map(paraDTO)
  }
}

/** Detalha uma OS do cliente autenticado, com orçamento e link de pagamento. */
export class DetalharMinhaOrdem implements CasoDeUso<EntradaDoCliente, OrdemDoClienteDTO> {
  constructor(
    private readonly ordens: RepositorioDeOrdensServico,
    private readonly sagas: RepositorioDeSagas
  ) {}

  async executar({ clienteId, ordemId }: EntradaDoCliente): Promise<OrdemDoClienteDTO> {
    const ordem = await this.ordens.buscarPorId(ordemId)
    if (!ordem || ordem.clienteId !== clienteId) {
      throw new RecursoNaoEncontrado('Ordem de Serviço', ordemId)
    }
    const saga = await this.sagas.buscarPorOrdem(ordemId)
    return {
      ...paraDTO(ordem),
      orcamentoId: saga?.dados.orcamentoId ?? null,
      linkDePagamento: saga?.dados.linkDePagamento ?? null,
      posicaoNaFila: saga?.dados.posicaoNaFila ?? null,
      motivoDoEncerramento: saga?.desfecho ? saga.motivo : null,
    }
  }
}
