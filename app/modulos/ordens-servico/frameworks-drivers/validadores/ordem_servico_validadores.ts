import vine from '@vinejs/vine'
import { PrioridadeOS } from '../../entities/objetos-de-valor/prioridade-os.js'

export const criarOrdemServicoValidator = vine.compile(
  vine.object({
    clienteId: vine.string().trim().uuid(),
    veiculoId: vine.string().trim().uuid(),
    descricaoDoProblema: vine.string().trim().maxLength(1000).optional(),
    prioridade: vine.enum(Object.values(PrioridadeOS)).optional(),
  })
)

export const cancelarOrdemServicoValidator = vine.compile(
  vine.object({
    motivo: vine.string().trim().maxLength(300).optional(),
  })
)
