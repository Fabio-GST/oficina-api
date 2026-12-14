import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Saga da Ordem de Serviço (ADR 0008) e mensageria confiável (ADR 0010):
 *
 * - `ordens_servico.descricao_do_problema`: o relato do cliente, enviado ao
 *   Execução Service no início do diagnóstico.
 * - `sagas`: estado do orquestrador, uma por OS, com controle otimista.
 * - `mensagens_de_saida`: caixa de saída (outbox), gravada na mesma transação.
 * - `mensagens_processadas`: ids já consumidos (consumidor idempotente).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('ordens_servico', (table) => {
      table.string('descricao_do_problema', 1000).notNullable().defaultTo('')
    })

    this.schema.createTable('sagas', (table) => {
      table.string('id', 36).primary()
      table
        .string('ordem_servico_id', 36)
        .notNullable()
        .unique()
        .references('id')
        .inTable('ordens_servico')
        .onDelete('CASCADE')
      table.string('estado', 30).notNullable()
      table.string('passo', 40).notNullable()
      table.dateTime('prazo_do_passo', { precision: 3 }).nullable()
      table.integer('revisao').unsigned().notNullable()
      // Identificadores devolvidos pelos outros serviços e o link de pagamento.
      table.json('dados').notNullable()
      // Compensações pendentes, na ordem em que serão enviadas.
      table.json('compensacoes').notNullable()
      table.json('historico').notNullable()
      table.string('motivo', 500).nullable()
      table.integer('versao').unsigned().notNullable()
      table.dateTime('criada_em', { precision: 3 }).notNullable()
      table.dateTime('atualizado_em', { precision: 3 }).notNullable()

      table.index(['estado', 'prazo_do_passo'])
    })

    this.schema.createTable('mensagens_de_saida', (table) => {
      // Ordem de registro, inclusive entre mensagens do mesmo milissegundo.
      table.bigIncrements('sequencia')
      table.string('id', 36).notNullable().unique()
      table.string('tipo', 60).notNullable()
      table.json('conteudo').notNullable()
      table.json('rastreamento').notNullable()
      table.dateTime('registrada_em', { precision: 3 }).notNullable()
      table.dateTime('publicada_em', { precision: 3 }).nullable()

      table.index(['publicada_em', 'sequencia'])
    })

    this.schema.createTable('mensagens_processadas', (table) => {
      table.string('id', 36).primary()
      table.dateTime('processada_em', { precision: 3 }).notNullable()

      table.index(['processada_em'])
    })
  }

  async down() {
    this.schema.dropTable('mensagens_processadas')
    this.schema.dropTable('mensagens_de_saida')
    this.schema.dropTable('sagas')
    this.schema.alterTable('ordens_servico', (table) => {
      table.dropColumn('descricao_do_problema')
    })
  }
}
