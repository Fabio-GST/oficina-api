import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Fase 4 (ADR 0007): catálogo de serviços, estoque e compras passaram ao
 * Execução Service (DynamoDB) e os pagamentos ao Billing Service (PostgreSQL).
 * O OS Service deixa de guardar esses dados. Os dados existentes não são
 * migrados: o ambiente da AWS Academy é recriado a cada sessão e os outros
 * serviços têm a sua própria carga inicial.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.dropTableIfExists('pagamentos')
    this.schema.dropTableIfExists('solicitacoes_compra')
    this.schema.dropTableIfExists('pecas')
    this.schema.dropTableIfExists('servicos')
  }

  /**
   * Recria as tabelas, vazias, com a estrutura que tinham ao fim da Fase 3,
   * para que as migrações anteriores possam ser revertidas. Os dados não
   * voltam: eles pertencem a outros serviços.
   */
  async down() {
    this.schema.createTable('servicos', (table) => {
      table.string('id', 36).primary()
      table.string('nome').notNullable()
      table.text('descricao').nullable()
      table.integer('preco_centavos').unsigned().notNullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').notNullable()
      table.boolean('ativo').notNullable().defaultTo(true)
      table.integer('tempo_estimado_minutos').unsigned().nullable()
    })
    this.schema.createTable('pecas', (table) => {
      table.string('id', 36).primary()
      table.string('nome').notNullable()
      table.text('descricao').nullable()
      table.integer('preco_centavos').unsigned().notNullable()
      table.integer('quantidade_estoque').unsigned().notNullable().defaultTo(0)
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').notNullable()
      table.integer('quantidade_reservada').unsigned().notNullable().defaultTo(0)
      table.integer('estoque_minimo').unsigned().notNullable().defaultTo(0)
    })
    this.schema.createTable('solicitacoes_compra', (table) => {
      table.string('id', 36).primary()
      table.string('peca_id', 36).notNullable().references('id').inTable('pecas')
      table.integer('quantidade').unsigned().notNullable()
      table.string('status', 20).notNullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('recebida_em').nullable()
    })
    this.schema.createTable('pagamentos', (table) => {
      table.string('id', 36).primary()
      table.string('ordem_id', 36).notNullable()
      table.integer('total_centavos').unsigned().notNullable()
      table.integer('desconto_centavos').unsigned().notNullable().defaultTo(0)
      table.integer('pago_centavos').unsigned().notNullable().defaultTo(0)
      table.string('status', 20).notNullable()
      table.string('nota_fiscal_numero', 40).nullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').notNullable()
    })
  }
}
