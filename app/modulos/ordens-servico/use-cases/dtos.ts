import type { OrdemServico } from '../entities/ordem-servico.js'
import type { SagaDaOrdem } from '../entities/saga/saga-da-ordem.js'

export interface ItemDTO {
  id: string
  tipo: 'SERVICO' | 'PECA'
  referenciaId: string
  descricao: string
  precoUnitario: number
  quantidade: number
  subtotal: number
}

export interface OrdemServicoDTO {
  id: string
  clienteId: string
  veiculoId: string
  status: string
  prioridade: string
  descricaoDoProblema: string
  orcamento: number
  itens: ItemDTO[]
  historico: { status: string; ocorridoEm: string }[]
  criadaEm: string
  saga?: SagaDTO
}

/** Andamento da Saga que coordena a OS (ADR 0008). */
export interface SagaDTO {
  id: string
  estado: string
  passo: string
  revisao: number
  prazoDoPasso: string | null
  motivo: string | null
  orcamentoId: string | null
  pagamentoId: string | null
  linkDePagamento: string | null
  posicaoNaFila: number | null
  compensacoesPendentes: string[]
  historico: { em: string; evento: string; detalhe?: string }[]
}

export interface AndamentoDTO {
  id: string
  status: string
  orcamento: number
  historico: { status: string; ocorridoEm: string }[]
}

export function paraDTO(ordem: OrdemServico): OrdemServicoDTO {
  return {
    id: ordem.id,
    clienteId: ordem.clienteId,
    veiculoId: ordem.veiculoId,
    status: ordem.status.valor,
    prioridade: ordem.prioridade,
    descricaoDoProblema: ordem.descricaoDoProblema,
    orcamento: ordem.orcamento().reais,
    itens: ordem.itens.map((item) => ({
      id: item.id,
      tipo: item.tipo,
      referenciaId: item.referenciaId,
      descricao: item.descricao,
      precoUnitario: item.precoUnitario.reais,
      quantidade: item.quantidade,
      subtotal: item.subtotal.reais,
    })),
    historico: ordem.historico.map((h) => ({
      status: h.status,
      ocorridoEm: h.ocorridoEm.toISO() ?? '',
    })),
    criadaEm: ordem.criadaEm.toISO() ?? '',
  }
}

export function paraAndamentoDTO(ordem: OrdemServico): AndamentoDTO {
  return {
    id: ordem.id,
    status: ordem.status.valor,
    orcamento: ordem.orcamento().reais,
    historico: ordem.historico.map((h) => ({
      status: h.status,
      ocorridoEm: h.ocorridoEm.toISO() ?? '',
    })),
  }
}

export function paraSagaDTO(saga: SagaDaOrdem): SagaDTO {
  return {
    id: saga.id,
    estado: saga.estado,
    passo: saga.passo,
    revisao: saga.revisao,
    prazoDoPasso: saga.prazoDoPasso?.toISOString() ?? null,
    motivo: saga.motivo,
    orcamentoId: saga.dados.orcamentoId ?? null,
    pagamentoId: saga.dados.pagamentoId ?? null,
    linkDePagamento: saga.dados.linkDePagamento ?? null,
    posicaoNaFila: saga.dados.posicaoNaFila ?? null,
    compensacoesPendentes: [...saga.compensacoes],
    historico: [...saga.historico],
  }
}

/** OS com o andamento da sua Saga, quando houver. */
export function paraDTOComSaga(ordem: OrdemServico, saga: SagaDaOrdem | null): OrdemServicoDTO {
  return saga ? { ...paraDTO(ordem), saga: paraSagaDTO(saga) } : paraDTO(ordem)
}
