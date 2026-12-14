import { RepositorioSql } from '#shared/frameworks-drivers/banco/repositorio-sql'
import { cliente } from '#shared/frameworks-drivers/contexto-transacional'
import { data, json, lerData, lerDataOpcional, lerJson } from '#shared/frameworks-drivers/banco/sql'
import {
  SagaDaOrdem,
  type EstadoDaSaga,
  type PassoDaSaga,
  type PrazosDaSaga,
  EstadoDaSaga as Estados,
} from '../../entities/saga/saga-da-ordem.js'
import type { RepositorioDeSagas } from '../../use-cases/ports/repositorio-de-sagas.js'

const TABELA = 'sagas'

/** Estado das Sagas na tabela `sagas` do MySQL, com controle otimista por `versao`. */
export class RepositorioDeSagasSql
  extends RepositorioSql<SagaDaOrdem>
  implements RepositorioDeSagas
{
  protected readonly tabela = TABELA

  constructor(private readonly prazos?: PrazosDaSaga) {
    super()
  }

  salvar(saga: SagaDaOrdem): Promise<void> {
    return this.gravar(saga)
  }

  async buscarPorId(id: string): Promise<SagaDaOrdem | null> {
    const linha = await cliente().from(TABELA).where('id', id).first()
    return linha ? this.reconstituir(linha) : null
  }

  async buscarPorOrdem(ordemServicoId: string): Promise<SagaDaOrdem | null> {
    const linha = await cliente().from(TABELA).where('ordem_servico_id', ordemServicoId).first()
    return linha ? this.reconstituir(linha) : null
  }

  async vencidas(agora: Date, limite: number): Promise<SagaDaOrdem[]> {
    const linhas = await cliente()
      .from(TABELA)
      .whereIn('estado', [Estados.EM_ANDAMENTO, Estados.COMPENSANDO])
      .whereNotNull('prazo_do_passo')
      .where('prazo_do_passo', '<=', data(agora))
      .orderBy('prazo_do_passo', 'asc')
      .limit(limite)
    return linhas.map((linha) => this.reconstituir(linha))
  }

  protected paraLinha(saga: SagaDaOrdem): Record<string, unknown> {
    return {
      id: saga.id,
      ordem_servico_id: saga.ordemServicoId,
      estado: saga.estado,
      passo: saga.passo,
      prazo_do_passo: data(saga.prazoDoPasso),
      revisao: saga.revisao,
      dados: json(saga.dados),
      compensacoes: json(saga.compensacoes),
      historico: json(saga.historico),
      motivo: saga.motivo,
      criada_em: data(saga.criadaEm),
    }
  }

  protected paraDominio(linha: Record<string, any>): SagaDaOrdem {
    return SagaDaOrdem.reconstituir(
      {
        id: linha.id,
        ordemServicoId: linha.ordem_servico_id,
        estado: linha.estado as EstadoDaSaga,
        passo: linha.passo as PassoDaSaga,
        prazoDoPasso: lerDataOpcional(linha.prazo_do_passo),
        revisao: Number(linha.revisao),
        dados: lerJson(linha.dados),
        compensacoes: lerJson(linha.compensacoes),
        historico: lerJson(linha.historico),
        motivo: linha.motivo ?? null,
        criadaEm: lerData(linha.criada_em),
      },
      this.prazos
    )
  }
}
