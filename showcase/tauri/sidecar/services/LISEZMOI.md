# Services gratuits de Jarvis

Un serveur MCP local, sans dépendance et sans clé, que Jarvis lance avec son propre Node.

- `catalogue.mjs` : les services gratuits, une ligne chacun. `applis.mjs` : les applis à connecter (adresses MCP officielles).
- `lecture.mjs` : lecture en https, adresse fixe, délai et taille limités, cache d'une minute.
- `outils.mjs` : météo sur deux sources, radar de pluie, avions, radars routiers, recherche dans le catalogue.
- `node services/verifie.mjs [catégorie]` et `node services/verifie-applis.mjs` : tout tester en vrai.
- `node test/services.test.mjs` : tests sans réseau.

Les villes et mots demandés partent chez le service interrogé (Open-Meteo, OpenStreetMap…), jamais autre chose.
Idées de services : https://github.com/public-apis/public-apis
