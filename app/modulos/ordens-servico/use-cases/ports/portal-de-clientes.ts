/**
 * Porta ACL para o contexto de Clientes, na linguagem de Ordens de Serviço.
 * Expõe apenas o que este módulo precisa de um cliente: a identificação e o
 * contato que o Billing usa para enviar o orçamento.
 */
export interface ClienteDaOrdem {
  id: string
  nome: string
  email: string | null
}

export interface PortalDeClientes {
  obterCliente(id: string): Promise<ClienteDaOrdem | null>
}
