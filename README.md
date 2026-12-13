# weathersailing.mcp

MCP-server til sejlere i danske farvande. Giv din AI-assistent vind, bølger, strøm, vandstand og farvandsefterretninger for en position — og få svar på "kan jeg sejle i morgen?".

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

Første start tager lidt tid, fordi serveren hentes og bygges. Genstart klienten bagefter.

## Værktøjer

Alle værktøjer tager en position (`lat`, `lon`). Assistenten finder selv koordinaterne ud fra den havn eller det farvand, du nævner.

| Værktøj | Hvad det gør |
| --- | --- |
| `sailing_brief` | Samlet briefing: prognose hver tredje time, sejlvinduer, målt og forventet vandstand, advarsler i nærheden. |
| `marine_forecast` | Time for time, op til 60 timer: vind og stød (m/s, knob, Beaufort), bølgehøjde, -retning og -periode, strøm, vandstand, temperatur, nedbør og sigt. |
| `sailing_window` | Finder perioderne, hvor vind, stød, bølger og sigt holder sig inden for dine grænser, og siger, hvad der bryder dem resten af tiden. |
| `water_level` | Seneste målinger fra de nærmeste vandstandsmålere og stormflodsmodellens prognose for positionen. |
| `nautical_warnings` | Aktive navigationsadvarsler og Efterretninger for Søfarende inden for en radius, nærmeste først. |

Standardgrænserne i `sailing_window` er forsigtige: vind 10 m/s, stød 14 m/s, bølger 1 m, sigt 2 km. Sæt dem efter båd og besætning.

## Datakilder

| Data | Kilde | Model eller system |
| --- | --- | --- |
| Vind, stød, temperatur, tryk, sigt, nedbør | DMI's åbne prognosedata | HARMONIE DINI |
| Bølger | DMI's åbne prognosedata | WAM, danske farvande (ellers Nordsøen–Østersøen) |
| Strøm og vandstandsprognose | DMI's åbne prognosedata | DKSS, indre danske farvande (ellers Nordsøen–Østersøen) |
| Målt vandstand og vandtemperatur | DMI's åbne observationsdata | DMI's og Kystdirektoratets målere |
| Advarsler og efterretninger | Niord | Navigationsadvarsler og Efterretninger for Søfarende |

Svar gemmes i hukommelsen i 5–10 minutter (stationslisten i et døgn), så gentagne spørgsmål ikke belaster kilderne.

## Sådan skal tallene læses

- Vind- og bølgeretning er den retning, de kommer fra. Strømretning er den retning, strømmen løber hen.
- Modellerne regner i et gitter. Hvert svar oplyser, hvor langt det brugte modelpunkt ligger fra din position. En havn eller en strand rammer ofte et punkt, der er land i modellen; så bruges det nærmeste punkt på vandet få kilometer ude, og ellers den grovere model. Findes der ingen, udelades værdien.
- Vandstandsprognosen er i forhold til middelvandstand. Målingerne er i forhold til DVR90, hvor måleren har den serie.
- Afstand til en efterretning er målt til det nærmeste punkt, linjestykke eller område i den.

## Ikke til navigation

Værktøjet er et hjælpemiddel til planlægning. Modeldata kan tage fejl, målere kan falde ud, og en sproglig assistent kan misforstå. Brug DMI's farvandsudsigt, gældende varsler, søkort og dit eget skøn, før du sejler.

## Udvikling

```bash
npm install
npm test          # enhedstest og kald af alle værktøjer over stdio, uden netværk
npm run smoke     # rigtige kald mod DMI og Niord, ca. ti forespørgsler
```

Koden ligger i `src/`: `dmi/edr.ts` (prognoser), `dmi/ocean.ts` (vandstandsmålere), `niord.ts` (efterretninger), `forecast.ts` (sammenfletning, enheder, sejlvindue), `format.ts` (tekst) og `index.ts` (værktøjerne).

## Licens

MIT. Data tilhører DMI og de danske myndigheder bag Niord og bruges på deres vilkår for åbne data.
