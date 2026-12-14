import type { ManipuladorDeMensagem } from '#shared/use-cases/processador-de-mensagens'
import type { Mensagem } from '#shared/use-cases/mensagem'
import { EVENTOS_DA_SAGA, type ReagirAoEventoDaSaga } from '../../use-cases/saga/orquestrador.js'

/** Entrega à Saga um evento dos outros serviços (um manipulador por tipo). */
export class AoReceberEventoDaSaga implements ManipuladorDeMensagem {
  constructor(
    readonly tipo: string,
    private readonly reagir: ReagirAoEventoDaSaga
  ) {}

  manipular(mensagem: Mensagem): Promise<void> {
    return this.reagir.executar(mensagem)
  }
}

/** Um manipulador para cada evento que a fila do OS Service assina. */
export function manipuladoresDaSaga(reagir: ReagirAoEventoDaSaga): AoReceberEventoDaSaga[] {
  return EVENTOS_DA_SAGA.map((tipo) => new AoReceberEventoDaSaga(tipo, reagir))
}
