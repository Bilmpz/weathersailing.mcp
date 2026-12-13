# weathersailing.mcp

MCP-server til sejlere i danske farvande. Giv din AI-assistent vind, bølger, strøm, vandstand og farvandsefterretninger for en position

Version 1.0.0 · bygger på åbne data fra DMI og Niord · ingen API-nøgler

## Hvad kan man spørge om?

- "Kan jeg sejle fra Helsingør til Ven i morgen formiddag? Båden er en 26 fods sejlbåd."
- "Hvornår er der under 8 m/s ved Marselisborg de næste to døgn?"
- "Hvor højt står vandet i Køge Havn lige nu, og hvad sker der i nat?"
- "Er der skydeøvelser eller advarsler omkring Sjællands Odde?"

## Installation

Kræver [Node.js](https://nodejs.org) 22 eller nyere. Tilføj serveren i din MCP-klients konfiguration:

```json
{
  "mcpServers": {
    "sejlvejr": {
      "command": "npx",
      "args": ["-y", "github:Bilmpz/weathersailing.mcp"]
    }
  }
}
```
