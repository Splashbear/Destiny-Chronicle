/**
 * Bundled D1/D2 raid, dungeon, Pantheon, and exclusion activity definitions for
 * server-side Guardian Firsts computation.
 *
 * Parity with the site's ActivityDbService maps and bundled manifest JSONs is
 * enforced by firsts-archive-compute.test.ts.
 */

export interface CompactActivityDef {
  name: string;
  typeHash?: number;
  directMode?: number;
  modeTypes?: readonly number[];
}

export const D1_FAMILY_MAP: Readonly<Record<string, string>> = {
  "112157962": "Crota's End",
  "260765522": "Wrath of the Machine",
  "430160982": "Wrath of the Machine",
  "708693006": "Vault of Glass",
  "856898338": "Vault of Glass",
  "898834093": "Crota's End",
  "1016659723": "King's Fall",
  "1099433614": "Wrath of the Machine",
  "1342567280": "Wrath of the Machine",
  "1387993552": "Wrath of the Machine",
  "1733556769": "King's Fall",
  "1836893116": "Crota's End",
  "1836893119": "Crota's End",
  "2324706853": "Crota's End",
  "2578867903": "Wrath of the Machine",
  "2659248068": "Vault of Glass",
  "2659248069": "Vault of Glass",
  "2659248071": "Vault of Glass",
  "3356249023": "Wrath of the Machine",
  "3534581229": "King's Fall",
  "3801607287": "Vault of Glass",
  "3978884648": "King's Fall",
  "4000873610": "Crota's End",
  "4007500989": "Wrath of the Machine",
  "4038697181": "Vault of Glass"
};

export const D1_RAID_VARIANT_BY_REFERENCE_ID: Readonly<Record<string, string>> = {
  "112157962": "Hard",
  "260765522": "Normal",
  "430160982": "390 Light",
  "708693006": "Hard",
  "856898338": "390 Light",
  "898834093": "Normal",
  "1016659723": "Hard",
  "1099433614": "Hard",
  "1342567280": "Hard",
  "1387993552": "Hard",
  "1733556769": "Normal",
  "1836893116": "Normal",
  "1836893119": "Hard",
  "2324706853": "390 Light",
  "2578867903": "Normal",
  "2659248068": "Hard",
  "2659248069": "Hard",
  "2659248071": "Normal",
  "3356249023": "390 Light",
  "3534581229": "Normal",
  "3801607287": "Normal",
  "3978884648": "390 Light",
  "4000873610": "390 Light",
  "4007500989": "Normal",
  "4038697181": "390 Light"
};

export const D1_ACTIVITY_NAMES: Readonly<Record<string, string>> = {
  "112157962": "Crota's End",
  "260765522": "Wrath of the Machine",
  "430160982": "Wrath of the Machine",
  "708693006": "Vault of Glass",
  "856898338": "Vault of Glass",
  "898834093": "Crota's End",
  "1016659723": "King's Fall",
  "1099433614": "Wrath of the Machine",
  "1342567280": "Wrath of the Machine",
  "1387993552": "Wrath of the Machine",
  "1733556769": "King's Fall",
  "1836893116": "Crota's End",
  "1836893119": "Crota's End",
  "2324706853": "Crota's End",
  "2578867903": "Wrath of the Machine",
  "2659248068": "Vault of Glass",
  "2659248069": "Vault of Glass",
  "2659248071": "Vault of Glass",
  "3356249023": "Wrath of the Machine",
  "3534581229": "King's Fall",
  "3801607287": "Vault of Glass",
  "3978884648": "King's Fall",
  "4000873610": "Crota's End",
  "4007500989": "Wrath of the Machine",
  "4038697181": "Vault of Glass"
};

export const D2_ACTIVITY_FAMILY_MAP: Readonly<Record<string, string>> = {
  "89727599": "Leviathan: Normal",
  "94140435": "Shining Sands",
  "107319834": "Crota's End: Standard",
  "119944200": "Leviathan, Spire of Stars: Normal",
  "124340010": "Ghosts of the Deep: Ultimatum",
  "156253568": "Crota's End: Legend",
  "247869137": "Sundered Doctrine: Normal",
  "287649202": "Leviathan: Normal",
  "300092127": "Vesper's Host: Normal",
  "313828469": "Ghosts of the Deep: Standard",
  "342590048": "Sparrow Racing League",
  "417231112": "Leviathan: Normal",
  "421023204": "King's Fall",
  "508802457": "Leviathan: Normal",
  "548750096": "Scourge of the Past: Normal",
  "672398899": "Infinite Descent",
  "708693006": "Vault of Glass",
  "715153594": "Prophecy: Eternity",
  "757116822": "Leviathan: Normal",
  "771164842": "Leviathan: Normal",
  "785700673": "Pit of Heresy: Master",
  "785700678": "Pit of Heresy: Expert",
  "809170886": "Leviathan, Eater of Worlds: Prestige",
  "898834093": "Crota's End",
  "910380154": "Deep Stone Crypt: Normal",
  "940375169": "Salvation's Edge: Standard",
  "943878085": "Spire of the Watcher: Explorer",
  "960175301": "Crown of Sorrow: Normal",
  "1042180643": "Garden of Salvation: Normal",
  "1044919065": "The Desert Perpetual: Standard",
  "1063970578": "King's Fall: Expert",
  "1077850348": "Prophecy: Normal",
  "1079634867": "Haakon Precipice",
  "1094262727": "Ghosts of the Deep: Explorer",
  "1112917203": "Grasp of Avarice: Master",
  "1225969316": "Spire of the Watcher: Explorer",
  "1262462921": "Spire of the Watcher: Standard",
  "1347078175": "The Shattered Throne: Standard",
  "1374392663": "King's Fall: Standard",
  "1375089621": "Pit of Heresy: Normal",
  "1441982566": "Vow of the Disciple: Standard",
  "1485585878": "Vault of Glass: Normal",
  "1507509200": "Crota's End: Master",
  "1516551982": "Pantheon: Calus Resplendent",
  "1541433876": "Salvation's Edge: Standard",
  "1566480315": "Crota's End: Standard",
  "1661734046": "Last Wish: Normal",
  "1668217731": "Duality: Master",
  "1681562271": "Vault of Glass: Master",
  "1685065161": "Leviathan: Normal",
  "1699948563": "Leviathan: Normal",
  "1733556769": "King's Fall",
  "1751043439": "Sparrow Racing League",
  "1754635208": "Equilibrium: Contest",
  "1788465402": "Prophecy: Explorer",
  "1800508819": "Leviathan: Normal",
  "1801496203": "Spire of the Watcher: Master",
  "1875726950": "Leviathan: Normal",
  "1915770060": "Vesper's Host: Normal",
  "2004855007": "Warlord's Ruin: Standard",
  "2032534090": "The Shattered Throne: Standard",
  "2122313384": "Last Wish: Standard",
  "2164432138": "Leviathan, Eater of Worlds: Normal",
  "2227496071": "Campus Martius",
  "2296818662": "Spire of the Watcher: Master",
  "2381413764": "Root of Nightmares: Normal",
  "2449714930": "Leviathan: Normal",
  "2497200493": "Garden of Salvation: Normal",
  "2530656885": "Pantheon: Morgeth Surpassing",
  "2534833093": "Warlord's Ruin: Master",
  "2559374368": "Pit of Heresy: Legend",
  "2559374374": "Pit of Heresy: Master",
  "2559374375": "Pit of Heresy: Master",
  "2578867903": "Wrath of the Machine",
  "2582501063": "Pit of Heresy: Standard",
  "2586252122": "The Desert Perpetual (Epic): Contest",
  "2632405857": "Shining Sands",
  "2659723068": "Garden of Salvation: Normal",
  "2693136600": "Leviathan: Normal",
  "2693136601": "Leviathan: Normal",
  "2693136602": "Leviathan: Normal",
  "2693136603": "Leviathan: Normal",
  "2693136604": "Leviathan: Normal",
  "2693136605": "Leviathan: Normal",
  "2716998124": "Ghosts of the Deep: Master",
  "2727361621": "Equilibrium: Standard",
  "2812525063": "Scourge of the Past: Normal",
  "2823159265": "Duality: Standard",
  "2880643637": "Campus Martius",
  "2897223272": "King's Fall: Normal",
  "2918919505": "Root of Nightmares: Master",
  "2961030534": "Ghosts of the Deep: Eternity",
  "2964135793": "King's Fall: Master",
  "3004605630": "Leviathan, Spire of Stars: Normal",
  "3012587626": "Duality: Master",
  "3022541210": "Vault of Glass: Normal",
  "3089205900": "Leviathan, Eater of Worlds: Prestige",
  "3193125350": "Prophecy: Ultimatum",
  "3193152350": "Prophecy: Ultimatum",
  "3213556450": "Leviathan, Spire of Stars: Prestige",
  "3257594522": "King's Fall: Master",
  "3333172150": "Crown of Sorrow: Normal",
  "3339002067": "Spire of the Watcher: Ultimatum",
  "3446541099": "Leviathan: Normal",
  "3458480158": "Garden of Salvation: Normal",
  "3492566689": "Vesper's Host: Normal",
  "3521648250": "Sundered Doctrine: Master",
  "3528554193": "Haakon Precipice",
  "3532626736": "Sparrow Racing League",
  "3637651331": "Prophecy: Explorer",
  "3683857964": "Quantum Circuit",
  "3711931140": "Vault of Glass: Normal",
  "3774021532": "Grasp of Avarice: Master",
  "3801607287": "Vault of Glass",
  "3817322389": "The Desert Perpetual: Epic",
  "3834447244": "Sundered Doctrine: Normal",
  "3845997235": "Garden of Salvation: Normal",
  "3857338478": "Leviathan: Normal",
  "3870512513": "Infinite Descent",
  "3881495763": "Vault of Glass: Standard",
  "3889634515": "Vow of the Disciple: Master",
  "3896382790": "The Desert Perpetual: Contest",
  "3916343513": "Leviathan: Normal",
  "3976949817": "Deep Stone Crypt: Normal",
  "4007500989": "Wrath of the Machine",
  "4039317196": "Leviathan: Normal",
  "4046934917": "Spire of the Watcher: Eternity",
  "4058499058": "Quantum Circuit",
  "4078656646": "Grasp of Avarice: Standard",
  "4129614942": "Salvation's Edge: Master",
  "4148187374": "Prophecy: Master",
  "4156879541": "Vow of the Disciple: Legend",
  "4169648176": "The Pantheon: Oryx Exalted",
  "4169648177": "The Pantheon: Rhulk Indomitable",
  "4169648179": "The Pantheon: Atraks Sovereign",
  "4169648182": "The Pantheon: Nezarec Sublime",
  "4179289725": "Crota's End: Normal",
  "4190119662": "Ghosts of the Deep: Explorer",
  "4293676253": "Vesper's Host: Master"
};

export const D2_ACTIVITY_DEFS: Readonly<Record<string, CompactActivityDef>> = {
  "43862588": {
    "name": "Featured Encore: Morgeth: The Pantheon",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "145874766": {
    "name": "Featured Encore: Warpriest: The Pantheon",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "206811036": {
    "name": "Featured Encore: Insurrection Prime: The Pantheon",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "747671496": {
    "name": "Pantheon: Insurrection Prime Revolutionary: Customize",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "796488315": {
    "name": "Featured Reprise: Argos: The Pantheon",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "1566552947": {
    "name": "Featured Reprise: Calus: The Pantheon",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "1953549041": {
    "name": "Featured Reprise: Gahlran: The Pantheon",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "3975235718": {
    "name": "Featured Encore: Consecrated Mind: The Pantheon",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "89727599": {
    "name": "Leviathan",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "107319834": {
    "name": "Crota's End: Standard",
    "typeHash": 2043403989,
    "directMode": 82,
    "modeTypes": [
      82,
      7
    ]
  },
  "119944200": {
    "name": "Leviathan, Spire of Stars: Normal",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "124340010": {
    "name": "Ghosts of the Deep: Ultimatum",
    "typeHash": 608898761
  },
  "156253568": {
    "name": "Crota's End: Legend",
    "typeHash": 2043403989,
    "directMode": 82,
    "modeTypes": [
      82,
      7
    ]
  },
  "247869137": {
    "name": "Sundered Doctrine",
    "typeHash": 608898761
  },
  "287649202": {
    "name": "Leviathan",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "300092127": {
    "name": "Vesper's Host: Normal",
    "typeHash": 608898761
  },
  "313828469": {
    "name": "Ghosts of the Deep: Standard",
    "typeHash": 608898761,
    "directMode": 82,
    "modeTypes": [
      82,
      7
    ]
  },
  "417231112": {
    "name": "Leviathan: Prestige",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "508802457": {
    "name": "Leviathan: Prestige",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "548750096": {
    "name": "Scourge of the Past",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "715153594": {
    "name": "Prophecy: Eternity",
    "typeHash": 608898761
  },
  "757116822": {
    "name": "Leviathan: Prestige",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "771164842": {
    "name": "Leviathan: Prestige",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "785700673": {
    "name": "Pit of Heresy: Master",
    "typeHash": 608898761,
    "directMode": 82,
    "modeTypes": [
      82,
      7
    ]
  },
  "785700678": {
    "name": "Pit of Heresy: Expert",
    "typeHash": 608898761,
    "directMode": 82,
    "modeTypes": [
      82,
      7
    ]
  },
  "809170886": {
    "name": "Leviathan, Eater of Worlds: Prestige",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "910380154": {
    "name": "Deep Stone Crypt",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "940375169": {
    "name": "Salvation's Edge: Standard",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "943878085": {
    "name": "Spire of the Watcher: Explorer (Matchmade)",
    "typeHash": 608898761
  },
  "960175301": {
    "name": "Crown of Sorrow: Normal",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "1042180643": {
    "name": "Garden of Salvation",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "1063970578": {
    "name": "King's Fall: Expert",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "1077850348": {
    "name": "Prophecy",
    "typeHash": 608898761,
    "directMode": 82,
    "modeTypes": [
      82,
      7
    ]
  },
  "1094262727": {
    "name": "Ghosts of the Deep: Explorer",
    "typeHash": 608898761
  },
  "1112917203": {
    "name": "Grasp of Avarice: Master",
    "typeHash": 608898761,
    "directMode": 82,
    "modeTypes": [
      82,
      7
    ]
  },
  "1225969316": {
    "name": "Spire of the Watcher: Explorer",
    "typeHash": 608898761
  },
  "1262462921": {
    "name": "Spire of the Watcher: Standard",
    "typeHash": 608898761,
    "directMode": 82,
    "modeTypes": [
      82,
      7
    ]
  },
  "1374392663": {
    "name": "King's Fall: Standard",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "1375089621": {
    "name": "Pit of Heresy: Normal",
    "typeHash": 608898761,
    "directMode": 82,
    "modeTypes": [
      82,
      7
    ]
  },
  "1441982566": {
    "name": "Vow of the Disciple: Standard",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "1485585878": {
    "name": "Vault of Glass: Challenge Mode",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "1507509200": {
    "name": "Crota's End: Master",
    "typeHash": 2043403989,
    "directMode": 82,
    "modeTypes": [
      82,
      7
    ]
  },
  "1541433876": {
    "name": "Salvation's Edge: Standard",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "1566480315": {
    "name": "Crota's End: Standard",
    "typeHash": 2043403989,
    "directMode": 82,
    "modeTypes": [
      82,
      7
    ]
  },
  "1661734046": {
    "name": "Last Wish: Normal",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "1668217731": {
    "name": "Duality: Master",
    "typeHash": 608898761
  },
  "1681562271": {
    "name": "Vault of Glass: Master",
    "typeHash": 2043403989
  },
  "1685065161": {
    "name": "Leviathan: Prestige",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "1699948563": {
    "name": "Leviathan",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "1788465402": {
    "name": "Prophecy: Explorer (Matchmade)",
    "typeHash": 608898761
  },
  "1800508819": {
    "name": "Leviathan: Prestige",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "1801496203": {
    "name": "Spire of the Watcher: Master",
    "typeHash": 608898761
  },
  "1875726950": {
    "name": "Leviathan",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "1915770060": {
    "name": "Vesper's Host",
    "typeHash": 608898761
  },
  "2004855007": {
    "name": "Warlord's Ruin: Standard",
    "typeHash": 608898761,
    "directMode": 82,
    "modeTypes": [
      82,
      7
    ]
  },
  "2032534090": {
    "name": "The Shattered Throne",
    "typeHash": 608898761,
    "directMode": 82,
    "modeTypes": [
      82,
      7
    ]
  },
  "2122313384": {
    "name": "Last Wish: Standard",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "2164432138": {
    "name": "Leviathan, Eater of Worlds",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "2192826039": {
    "name": "Salvation's Edge",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "2214608156": {
    "name": "Last Wish: Level 58",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "2214608157": {
    "name": "Last Wish: Level 55",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "2296818662": {
    "name": "Spire of the Watcher: Master",
    "typeHash": 608898761,
    "directMode": 82,
    "modeTypes": [
      82,
      7
    ]
  },
  "2381413764": {
    "name": "Root of Nightmares: Standard",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "2449714930": {
    "name": "Leviathan: Prestige",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "2497200493": {
    "name": "Garden of Salvation",
    "typeHash": 2043403989
  },
  "2534833093": {
    "name": "Warlord's Ruin: Master",
    "typeHash": 608898761,
    "directMode": 82,
    "modeTypes": [
      82,
      7
    ]
  },
  "2559374368": {
    "name": "Pit of Heresy: Legend",
    "typeHash": 608898761,
    "directMode": 82,
    "modeTypes": [
      82,
      7
    ]
  },
  "2559374374": {
    "name": "Pit of Heresy: Master",
    "typeHash": 608898761,
    "directMode": 82,
    "modeTypes": [
      82,
      7
    ]
  },
  "2559374375": {
    "name": "Pit of Heresy: Master",
    "typeHash": 608898761,
    "directMode": 82,
    "modeTypes": [
      82,
      7
    ]
  },
  "2582501063": {
    "name": "Pit of Heresy: Standard",
    "typeHash": 608898761,
    "directMode": 82,
    "modeTypes": [
      82,
      7
    ]
  },
  "2659723068": {
    "name": "Garden of Salvation",
    "typeHash": 2043403989
  },
  "2693136600": {
    "name": "Leviathan: Normal",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "2693136601": {
    "name": "Leviathan: Normal",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "2693136602": {
    "name": "Leviathan: Normal",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "2693136603": {
    "name": "Leviathan: Normal",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "2693136604": {
    "name": "Leviathan: Normal",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "2693136605": {
    "name": "Leviathan: Normal",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "2716998124": {
    "name": "Ghosts of the Deep: Master",
    "typeHash": 608898761,
    "directMode": 82,
    "modeTypes": [
      82,
      7
    ]
  },
  "2812525063": {
    "name": "Scourge of the Past",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "2823159265": {
    "name": "Duality: Standard",
    "typeHash": 608898761,
    "directMode": 82,
    "modeTypes": [
      82,
      7
    ]
  },
  "2897223272": {
    "name": "King's Fall: Normal",
    "typeHash": 2043403989
  },
  "2906950631": {
    "name": "Vow of the Disciple",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "2918919505": {
    "name": "Root of Nightmares: Master",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "2961030534": {
    "name": "Ghosts of the Deep: Eternity",
    "typeHash": 608898761
  },
  "2964135793": {
    "name": "King's Fall: Master",
    "typeHash": 2043403989
  },
  "3004605630": {
    "name": "Leviathan, Spire of Stars",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "3012587626": {
    "name": "Duality: Master",
    "typeHash": 608898761,
    "directMode": 82,
    "modeTypes": [
      82,
      7
    ]
  },
  "3022541210": {
    "name": "Vault of Glass: Master",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "3089205900": {
    "name": "Leviathan, Eater of Worlds: Normal",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "3193125350": {
    "name": "Prophecy: Ultimatum",
    "typeHash": 608898761
  },
  "3213556450": {
    "name": "Leviathan, Spire of Stars: Prestige",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "3257594522": {
    "name": "King's Fall: Master",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "3333172150": {
    "name": "Crown of Sorrow: Normal",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "3339002067": {
    "name": "Spire of the Watcher: Ultimatum",
    "typeHash": 608898761
  },
  "3446541099": {
    "name": "Leviathan: Prestige",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "3458480158": {
    "name": "Garden of Salvation",
    "typeHash": 2043403989
  },
  "3492566689": {
    "name": "Vesper's Host",
    "typeHash": 608898761
  },
  "3521648250": {
    "name": "Sundered Doctrine: Master",
    "typeHash": 608898761
  },
  "3637651331": {
    "name": "Prophecy: Explorer",
    "typeHash": 608898761
  },
  "3711931140": {
    "name": "Vault of Glass",
    "typeHash": 2043403989
  },
  "3774021532": {
    "name": "Grasp of Avarice: Master",
    "typeHash": 608898761
  },
  "3834447244": {
    "name": "Sundered Doctrine: Normal",
    "typeHash": 608898761
  },
  "3845997235": {
    "name": "Garden of Salvation",
    "typeHash": 2043403989
  },
  "3857338478": {
    "name": "Leviathan: Prestige",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "3879860661": {
    "name": "Leviathan: Prestige",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "3881495763": {
    "name": "Vault of Glass: Standard",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "3889634515": {
    "name": "Vow of the Disciple: Master",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "3912437239": {
    "name": "Leviathan: Prestige",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "3916343513": {
    "name": "Leviathan",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "3976949817": {
    "name": "Deep Stone Crypt",
    "typeHash": 2043403989
  },
  "4039317196": {
    "name": "Leviathan",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "4046934917": {
    "name": "Spire of the Watcher: Eternity",
    "typeHash": 608898761
  },
  "4078656646": {
    "name": "Grasp of Avarice: Standard",
    "typeHash": 608898761,
    "directMode": 82,
    "modeTypes": [
      82,
      7
    ]
  },
  "4129614942": {
    "name": "Salvation's Edge: Master",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "4148187374": {
    "name": "Prophecy",
    "typeHash": 608898761,
    "directMode": 82,
    "modeTypes": [
      82,
      7
    ]
  },
  "4156879541": {
    "name": "Vow of the Disciple: Legend",
    "typeHash": 2043403989
  },
  "4169648176": {
    "name": "The Pantheon: Oryx Exalted",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "4169648177": {
    "name": "The Pantheon: Rhulk Indomitable",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "4169648179": {
    "name": "The Pantheon: Atraks Sovereign",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "4169648182": {
    "name": "The Pantheon: Nezarec Sublime",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "4179289725": {
    "name": "Crota's End: Normal",
    "typeHash": 2043403989,
    "directMode": 82,
    "modeTypes": [
      82,
      7
    ]
  },
  "4190119662": {
    "name": "Ghosts of the Deep: Explorer (Matchmade)",
    "typeHash": 608898761
  },
  "4206123728": {
    "name": "Leviathan: Prestige",
    "typeHash": 2043403989,
    "directMode": 4,
    "modeTypes": [
      4,
      7
    ]
  },
  "4217492330": {
    "name": "Vow of the Disciple: Master",
    "typeHash": 2043403989
  },
  "4293676253": {
    "name": "Vesper's Host: Master",
    "typeHash": 608898761
  }
};
