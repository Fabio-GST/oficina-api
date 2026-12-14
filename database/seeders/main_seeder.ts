import { randomUUID } from 'node:crypto'
import { BaseSeeder } from '@adonisjs/lucid/seeders'
import { servicoDeHash } from '#shared/frameworks-drivers/hash/servico-de-hash-adonis'
import UsuarioModel from '#modulos/autenticacao/frameworks-drivers/models/usuario_model'
import ClienteModel from '#modulos/clientes/frameworks-drivers/models/cliente_model'

export default class extends BaseSeeder {
  async run() {
    // Administrador inicial (credenciais para acesso às APIs administrativas).
    await UsuarioModel.updateOrCreate(
      { email: 'admin@oficina.com' },
      {
        id: randomUUID(),
        nome: 'Administrador',
        email: 'admin@oficina.com',
        senhaHash: await servicoDeHash.gerar('admin12345'),
      }
    )

    // Catálogo de serviços e peças ficam no Execução Service (Fase 4).

    // Clientes de demonstração (CPFs válidos pelos dígitos verificadores) para
    // o login por CPF na Function de autenticação. O último é inativo, para
    // demonstrar a recusa do token.
    const clientes = [
      { nome: 'Maria Silva', documento: '11144477735', email: 'maria@exemplo.com', ativo: true },
      { nome: 'João Souza', documento: '52998224725', email: 'joao@exemplo.com', ativo: true },
      { nome: 'Carlos Inativo', documento: '12345678909', email: null, ativo: false },
    ]
    for (const cliente of clientes) {
      await ClienteModel.updateOrCreate(
        { documento: cliente.documento },
        { id: randomUUID(), tipoDocumento: 'CPF', telefone: null, ...cliente }
      )
    }
  }
}
