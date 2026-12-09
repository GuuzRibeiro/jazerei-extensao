# Já Zerei: importe seus jogos

Extensão do Chrome que leva o seu histórico de jogos do **Backloggd**, do **Your Gamer Profile (YGP)**, da **Steam** e da **Epic Games** pra [Já Zerei](https://jazerei.com), a rede social de games em português.

O código está aberto pra qualquer pessoa conferir o que a extensão lê e o que ela não lê. É o mesmo código que vai pra loja do Chrome.

Extensão não oficial, sem ligação com o Backloggd, o YGP, a Valve (Steam) ou a Epic Games.

## Como funciona

1. Você entra na sua conta no site de origem, normalmente.
2. Na sua própria página aparece o botão **Levar pra Já Zerei**. Ele só aparece na conta de quem está logado, nunca no perfil de outra pessoa.
3. Quando você clica, a extensão copia as suas páginas, uma de cada vez, com pausa entre elas.
4. A cópia fica guardada **só no seu navegador** (`chrome.storage.local`).
5. Você clica em **Abrir na Já Zerei**. A página `jazerei.com/importar` recebe a cópia, você confere tudo e decide o que entra. Nada é gravado na sua conta sem você confirmar.

## O que ela lê

| Site | O que é copiado |
| --- | --- |
| Backloggd | Jogos jogados, jogando, backlog, lista de desejos, curtidos, favoritos e reviews (nota, texto e a marca de spoiler) |
| YGP | Seus jogos (com nota), a lista de desejos, as reviews e os favoritos |
| Steam | As análises que você escreveu (Perfil › Análises): o jogo, o polegar (recomendado ou não), o texto, a data e as horas registradas |
| Epic Games | Do histórico de compras: o nome de cada jogo, a data e se foi **pago ou grátis**. Também o seu nome de exibição da Epic, se você quiser mostrar no perfil |

## O que ela não lê

- Senhas. A extensão usa a sessão que você já tem aberta e nunca vê a senha.
- Outros sites. Ela só roda nas páginas da sua conta nos quatro sites acima e na página de importação da Já Zerei.
- Histórico de navegação.
- Da Epic: e-mail, endereço, forma de pagamento, cartão, número do pedido e **o valor das compras**. O valor vira "Pago" ou "Grátis" ainda na página da Epic (`epic.js`, funções `scrub` e `maskMoney`) e não sai de lá.

## Pra onde vai

A extensão não manda nada pra servidor nenhum. A cópia é entregue só à página `jazerei.com/importar`, no seu navegador, por `window.postMessage` (`jazerei.js`). Ela é apagada quando a importação termina. Se você não importar em 2 horas, ela é descartada.

Política de privacidade: https://jazerei.com/privacidade

## Permissões

- `storage` e `unlimitedStorage`: guardar a cópia no seu navegador até você importar (perfis grandes passam do limite padrão).
- Acesso aos sites: só as páginas listadas em `content_scripts` no `manifest.json`.

## Arquivos

| Arquivo | O que faz |
| --- | --- |
| `backloggd.js` | Botão e cópia no Backloggd |
| `ygp.js` | Botão e cópia no YGP |
| `steam.js` | Botão e cópia das análises da Steam |
| `epic.js` | Botão e cópia do histórico de compras da Epic |
| `jazerei.js` | Entrega a cópia à página de importação da Já Zerei |
| `config.js` | Endereço da página de importação e tempo de validade da cópia |
| `popup.html`, `popup.js`, `popup.css` | Janelinha do ícone na barra do navegador |
| `backloggd.css` | Visual do botão e do painel nos sites |

Quem entende o conteúdo copiado é o site da Já Zerei, não a extensão.

## Testar a partir do código

1. Baixe este repositório (Code › Download ZIP) e descompacte.
2. Abra `chrome://extensions` e ligue o **Modo do desenvolvedor**.
3. Clique em **Carregar sem compactação** e escolha a pasta.

## Licença

Código sob a licença MIT (arquivo `LICENSE`). A fonte Lexend, em `fonts/`, é distribuída sob a SIL Open Font License (arquivo `fonts/OFL.txt`).
