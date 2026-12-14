/**
 * Porta ACL para o contexto de Veículos, na linguagem de Ordens de Serviço:
 * a posse (para abrir a OS) e a identificação enviada ao diagnóstico.
 */
export interface VeiculoDaOrdem {
  id: string
  clienteId: string
  placa: string
  marca: string
  modelo: string
  ano: number
}

export interface PortalDeVeiculos {
  obterVeiculo(id: string): Promise<VeiculoDaOrdem | null>
}
