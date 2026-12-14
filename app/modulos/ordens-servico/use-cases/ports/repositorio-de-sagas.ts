import type { SagaDaOrdem } from '../../entities/saga/saga-da-ordem.js'

/**
 * Persistência do estado da Saga, com controle otimista de concorrência: duas
 * mensagens da mesma Saga processadas ao mesmo tempo não se sobrescrevem (uma
 * falha com `ConflitoDeConcorrencia` e volta para a fila).
 */
export interface RepositorioDeSagas {
  salvar(saga: SagaDaOrdem): Promise<void>
  buscarPorId(id: string): Promise<SagaDaOrdem | null>
  buscarPorOrdem(ordemServicoId: string): Promise<SagaDaOrdem | null>
  /** Sagas ativas cujo prazo do passo venceu. */
  vencidas(agora: Date, limite: number): Promise<SagaDaOrdem[]>
}
