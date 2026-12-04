# Demandez au musée — le chatbot IA, version autonome

Le guide IA du MUSEUM 2046 pour le défi Cyberg « IA qu’à demander » (La Nuit de l’Info 2026), sur sa propre page.

C’est **le même guide** que la bulle « Demandez au musée » qui est sur chaque page du musée : le même code, les mêmes outils MCP, et **la même clé Google Gemini**. La bulle reste dans le musée ; ce dossier permet d’ouvrir le guide seul, en grand.

## Lancer

Il faut Node.js 22.13 ou plus récent.

```
cd chatbotAI
npm install
npm run build
npm start
```

Ouvrez `http://localhost:3200`. Le musée (port 3000), le Truth Lab (port 3100) et le chatbot peuvent tourner en même temps.

**La clé Gemini** est la même que celle du musée, sans rien recopier : s’il n’y a pas de fichier `chatbotAI/.env`, le serveur lit automatiquement celui du musée (`../museum-2046/mcp-server/.env`). Le terminal dit d’où viennent les réglages, sans jamais afficher la clé, et vérifie au démarrage que Gemini répond.

## Ce que le chatbot partage avec le musée

- **Le code du guide** : `src/chat.ts`, `tools.ts`, `museum.ts`, `ai.ts`… sont des copies exactes de `museum-2046/mcp-server/src/`, et `site/js/guide.js` est le même fichier que la bulle du musée. Seul `src/serveur.ts` est propre au chatbot.
- **Le contenu** : le serveur lit les œuvres, les salles et les visites dans les fichiers du musée (`../museum-2046/data/`). Une œuvre ajoutée au musée est connue du chatbot au prochain démarrage. Sans le dossier `museum-2046` à côté, le serveur refuse de démarrer et explique pourquoi (`MUSEUM_SITE_DIR` pour un autre chemin).
- **La base** : une idée d’invention envoyée depuis le chatbot arrive dans la base du musée, chez les conservateurs, comme une idée envoyée depuis la bulle.
- **Les liens** : les liens des réponses mènent aux pages du musée (`http://localhost:3000` en local ; `MUSEUM_URL` pour l’adresse en ligne). Un lien vers un autre site reste du texte.

**Si vous modifiez le guide**, faites le même changement dans le musée et ici. Un test vérifie que les fichiers copiés sont identiques à ceux du musée, et dit lequel recopier sinon.

## Sécurité

- La clé reste sur le serveur : la page ne la voit jamais, et elle n’est jamais dans le dépôt (`.env` est exclu de GitHub).
- Le serveur ne donne que les fichiers de la page : jamais le code, les tests, le `.env` ou les fichiers du musée voisin.
- Une demande venue d’un autre site est refusée (403), comme une adresse de serveur inconnue (421).
- 20 questions par visiteur toutes les 10 minutes, et une limite d’appels à Gemini par jour (`CHAT_DAILY_LIMIT`).
- L’IA peut préparer une idée, mais seul le clic du visiteur sur « Confirmer l’envoi » l’envoie, avec un code à usage unique.
- La conversation n’est gardée que dans l’onglet du visiteur.

## Les tests

`npm test` lance 19 tests, avec un Gemini simulé au format réel : la page et les fichiers interdits, l’utilisation d’un outil MCP du musée avec la même clé, les liens vers le musée, une idée enregistrée dans la base du musée après confirmation, les refus (autre site, messages invalides, débit), le serveur sans clé, sans contenu du musée ou avec un port déjà pris, la lecture de la même clé, et l’identité des fichiers copiés.

Dans Chrome, 26 vérifications réussissent : le guide dans la page (sans bulle), une réponse avec son outil MCP, un lien qui ouvre la salle du musée, une idée confirmée, la page sans clé, sans serveur ou ouverte en double-clic, l’accessibilité (axe-core, WCAG 2.1 AA) sur ordinateur et téléphone, et aucun débordement à 320 px.

Non testé : le vrai Gemini depuis ce dossier, Firefox, Safari et un vrai téléphone.

## Les fichiers

| Fichier | Rôle |
| --- | --- |
| `src/serveur.ts` | le serveur du chatbot (port 3200) : la page, `/api/sante`, `/api/chat`, `/api/chat/confirmer` |
| `src/*.ts` (les autres) | copies du serveur du musée : guide IA, outils MCP, contenu, base, sécurité |
| `site/index.html` | la page du guide |
| `site/js/guide.js` | le guide, **le même fichier** que la bulle du musée |
| `site/css/chatbot.css` | la mise en page de cette page |
| `test/chatbot.test.ts` | les 19 tests |
| `.env.example` | les réglages possibles, sans aucune vraie clé |

## Mise en ligne

`render.yaml`, à la racine du dépôt, crée un service `chatbot-ai`. Render demande `LLM_API_KEY` (la même clé que le musée) et `MUSEUM_URL` (l’adresse du musée en ligne, pour les liens). En ligne, le chatbot a sa propre base sur Render : les idées envoyées depuis le chatbot en ligne ne rejoignent pas celles du musée en ligne.
