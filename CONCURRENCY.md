# Concorrência de gravação local

As gravações mutáveis (cadastro, movimentação, conferência, solicitação, auditoria, migração e restauração/limpeza) passam por Web Locks (`navigator.locks`) sob o lock `lumina-localstorage-write-v1`. A aba mantém um snapshot das chaves do Lumina e compara o armazenamento sob o lock antes de iniciar a mutação; também valida entre gravações multichave. Divergência, erro ao ler ou ausência de Web Locks bloqueiam a operação sem iniciar gravações e orientam recarregar/exportar um backup. A exportação dos CSVs de inventário e movimentações também exige manter esse lock durante a verificação e geração: o snapshot sozinho não é uma leitura atômica/compare-and-swap; sem Web Locks, uma alteração pode ocorrer logo após a comparação e o CSV pode representar um estado desatualizado. Portanto, os CSVs são bloqueados nesses navegadores; não se tenta liberar a exportação com uma segunda checagem de snapshot. `storage` events atualizam a detecção de alterações feitas por outra aba.

O snapshot sozinho não é compare-and-swap e não oferece atomicidade. A serialização cobre abas/origens cooperantes no mesmo navegador que usam esse lock. Escritores externos ou código antigo que ignore Web Locks ainda podem escrever entre verificações; `localStorage` não tem transação. Em falha parcial, o rollback só restaura chaves cujo valor ainda é exatamente o valor escrito pela operação, para não sobrescrever valor diferente de outra origem; rollback é best-effort, não uma transação durável. Para concorrência multi-dispositivo ou garantias transacionais, é necessário backend/IndexedDB com transações ou protocolo de coordenação compartilhado.

Validação: regressões Node testam conflito sequencial, serialização por lock entre abas simuladas e bloqueio fail-closed sem Web Locks. A execução Chromium real deve confirmar suporte/contexto seguro e comportamento E2E; os testes simulados não provam escalonamento/semântica de todos os navegadores.


## Limites de soma e backup

As operações de estoque no `script.js` devem validar a soma segura dos lotes antes de criar, editar, contar ou movimentar estoque; totais inválidos não podem ser tratados como zero. Exportação de backup também falha fechada se houver quantidade inválida ou soma acima de `Number.MAX_SAFE_INTEGER`.

**Integração pendente do módulo de backup:** `backup-security.js` deve aplicar a mesma regra no `validateBackup` antes de qualquer gravação/restauração, somando cada produto em inteiro seguro e rejeitando overflow (inclusive quando cada lote isolado é seguro). Essa validação pertence à alteração paralela do módulo de segurança; este change não altera `backup-security.js`. Revisar a integração antes de considerar a validação de importação de backup completa.

## Recuperação de inicialização

Se a captura inicial do snapshot falhar, a interface entra em recuperação e não executa migração. Uma nova tentativa só estabelece o snapshot se todas as chaves tiverem sido lidas na inicialização e seus valores brutos continuarem idênticos; chave não observada, erro persistente ou divergência mantém o bloqueio. Um snapshot obtido depois não é tratado como baseline novo quando a inicialização já havia funcionado e uma leitura posterior falha.

A comparação e a serialização não tornam `localStorage` transacional. Escritores externos que não cooperam com Web Locks podem correr entre as verificações; divergências observáveis bloqueiam ou interrompem a operação, mas uma corrida não observada não pode ser excluída nem atomicamente prevenida com esta API. Não se promete garantia contra esse caso; rollback permanece best-effort.

Testes desta alteração: `node --test tests/*.test.js` cobre migração bloqueada em recovery, JSON estrutural inválido, compatibilidade de contagem legada e recuperação segura após falha transitória de snapshot. `python3 tests/e2e-chromium.py` também exercita dados migráveis/corrompidos e rendering real no Chromium.
