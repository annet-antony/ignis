"""Preset areas: Italy and its 20 regions, each with its main cities.

Bounding boxes are (west, south, east, north) and approximate: they enclose
the region, so near borders they also take in a strip of the neighbours.
Cities are (name, lat, lon); picking one selects a circle around it.
"""

_REGIONS = [
    ("abruzzo", "Abruzzo", (13.02, 41.68, 14.79, 42.90), [
        ("L'Aquila", 42.350, 13.399), ("Pescara", 42.464, 14.214), ("Chieti", 42.351, 14.168),
        ("Teramo", 42.659, 13.704), ("Avezzano", 42.031, 13.426), ("Lanciano", 42.231, 14.390),
    ]),
    ("basilicata", "Basilicata", (15.33, 39.90, 16.87, 41.14), [
        ("Potenza", 40.640, 15.806), ("Matera", 40.666, 16.604), ("Melfi", 40.996, 15.656),
        ("Policoro", 40.213, 16.678),
    ]),
    ("calabria", "Calabria", (15.63, 37.92, 17.21, 40.15), [
        ("Catanzaro", 38.905, 16.594), ("Reggio Calabria", 38.111, 15.647), ("Cosenza", 39.298, 16.254),
        ("Crotone", 39.081, 17.127), ("Vibo Valentia", 38.676, 16.101), ("Lamezia Terme", 38.963, 16.309),
    ]),
    ("campania", "Campania", (13.76, 39.99, 15.81, 41.51), [
        ("Napoli", 40.852, 14.268), ("Salerno", 40.682, 14.768), ("Caserta", 41.073, 14.333),
        ("Avellino", 40.914, 14.790), ("Benevento", 41.130, 14.782), ("Pompei", 40.749, 14.500),
    ]),
    ("emilia-romagna", "Emilia-Romagna", (9.20, 43.73, 12.76, 45.14), [
        ("Bologna", 44.494, 11.343), ("Modena", 44.647, 10.925), ("Parma", 44.801, 10.328),
        ("Reggio Emilia", 44.698, 10.631), ("Ferrara", 44.838, 11.620), ("Ravenna", 44.418, 12.204),
        ("Rimini", 44.060, 12.566), ("Forlì", 44.222, 12.041), ("Piacenza", 45.052, 9.693),
    ]),
    ("friuli-venezia-giulia", "Friuli-Venezia Giulia", (12.32, 45.58, 13.92, 46.65), [
        ("Trieste", 45.650, 13.777), ("Udine", 46.063, 13.235), ("Pordenone", 45.956, 12.660),
        ("Gorizia", 45.941, 13.622),
    ]),
    ("lazio", "Lazio", (11.45, 40.78, 14.03, 42.84), [
        ("Roma", 41.903, 12.496), ("Latina", 41.467, 12.904), ("Frosinone", 41.640, 13.351),
        ("Viterbo", 42.417, 12.105), ("Rieti", 42.404, 12.857), ("Civitavecchia", 42.093, 11.796),
    ]),
    ("liguria", "Liguria", (7.49, 43.78, 10.07, 44.68), [
        ("Genova", 44.405, 8.946), ("La Spezia", 44.103, 9.824), ("Savona", 44.309, 8.477),
        ("Imperia", 43.889, 8.039), ("Sanremo", 43.815, 7.776),
    ]),
    ("lombardia", "Lombardia", (8.50, 44.68, 11.43, 46.64), [
        ("Milano", 45.464, 9.190), ("Bergamo", 45.698, 9.677), ("Brescia", 45.541, 10.211),
        ("Como", 45.810, 9.086), ("Monza", 45.584, 9.274), ("Varese", 45.817, 8.825),
        ("Pavia", 45.185, 9.155), ("Cremona", 45.133, 10.023), ("Mantova", 45.156, 10.791),
        ("Lecco", 45.856, 9.397), ("Lodi", 45.314, 9.503), ("Sondrio", 46.170, 9.873),
    ]),
    ("marche", "Marche", (12.18, 42.69, 13.92, 43.97), [
        ("Ancona", 43.616, 13.519), ("Pesaro", 43.910, 12.913), ("Macerata", 43.300, 13.453),
        ("Ascoli Piceno", 42.854, 13.575), ("Fermo", 43.160, 13.718), ("Urbino", 43.726, 12.636),
    ]),
    ("molise", "Molise", (13.94, 41.36, 15.16, 42.07), [
        ("Campobasso", 41.561, 14.668), ("Isernia", 41.596, 14.233), ("Termoli", 42.000, 14.995),
    ]),
    ("piemonte", "Piemonte", (6.63, 44.06, 9.21, 46.46), [
        ("Torino", 45.070, 7.687), ("Novara", 45.446, 8.622), ("Alessandria", 44.913, 8.615),
        ("Asti", 44.900, 8.207), ("Cuneo", 44.384, 7.543), ("Biella", 45.566, 8.054),
        ("Vercelli", 45.320, 8.418), ("Verbania", 45.922, 8.551),
    ]),
    ("puglia", "Puglia", (14.93, 39.79, 18.52, 42.23), [
        ("Bari", 41.117, 16.872), ("Taranto", 40.464, 17.247), ("Foggia", 41.462, 15.544),
        ("Lecce", 40.352, 18.170), ("Brindisi", 40.632, 17.936), ("Barletta", 41.320, 16.282),
        ("Andria", 41.227, 16.296),
    ]),
    ("sardegna", "Sardegna", (8.13, 38.86, 9.83, 41.31), [
        ("Cagliari", 39.224, 9.122), ("Sassari", 40.727, 8.561), ("Olbia", 40.923, 9.498),
        ("Nuoro", 40.321, 9.330), ("Oristano", 39.904, 8.592), ("Alghero", 40.558, 8.319),
    ]),
    ("sicilia", "Sicilia", (12.00, 36.60, 15.70, 38.85), [
        ("Palermo", 38.116, 13.361), ("Catania", 37.502, 15.087), ("Messina", 38.193, 15.554),
        ("Siracusa", 37.075, 15.287), ("Ragusa", 36.926, 14.725), ("Trapani", 38.018, 12.515),
        ("Agrigento", 37.311, 13.576), ("Caltanissetta", 37.490, 14.062), ("Enna", 37.567, 14.279),
    ]),
    ("toscana", "Toscana", (9.69, 42.24, 12.37, 44.47), [
        ("Firenze", 43.770, 11.256), ("Pisa", 43.716, 10.401), ("Livorno", 43.548, 10.311),
        ("Siena", 43.318, 11.331), ("Arezzo", 43.463, 11.880), ("Lucca", 43.843, 10.505),
        ("Grosseto", 42.760, 11.114), ("Prato", 43.880, 11.097), ("Pistoia", 43.933, 10.917),
        ("Massa", 44.035, 10.140),
    ]),
    ("trentino-alto-adige", "Trentino-Alto Adige", (10.38, 45.67, 12.48, 47.09), [
        ("Trento", 46.070, 11.121), ("Bolzano", 46.498, 11.355), ("Merano", 46.671, 11.159),
        ("Rovereto", 45.890, 11.040),
    ]),
    ("umbria", "Umbria", (12.09, 42.36, 13.26, 43.62), [
        ("Perugia", 43.111, 12.389), ("Terni", 42.564, 12.643), ("Foligno", 42.956, 12.703),
        ("Spoleto", 42.734, 12.738), ("Orvieto", 42.719, 12.111),
    ]),
    ("valle-d-aosta", "Valle d'Aosta", (6.80, 45.47, 7.94, 45.99), [
        ("Aosta", 45.737, 7.320),
    ]),
    ("veneto", "Veneto", (10.62, 44.79, 13.10, 46.68), [
        ("Venezia", 45.441, 12.316), ("Verona", 45.438, 10.992), ("Padova", 45.406, 11.877),
        ("Vicenza", 45.546, 11.546), ("Treviso", 45.667, 12.243), ("Rovigo", 45.071, 11.790),
        ("Belluno", 46.142, 12.217),
    ]),
]


def _slug(name: str) -> str:
    return "".join(c if c.isalnum() else "-" for c in name.lower()).strip("-")


AREAS = [{"id": "italy", "name": "Italy", "kind": "country", "bbox": [6.6, 35.4, 18.6, 47.1], "cities": []}] + [
    {
        "id": rid,
        "name": name,
        "kind": "region",
        "bbox": list(bbox),
        "cities": [{"id": f"{rid}/{_slug(c)}", "name": c, "lat": lat, "lon": lon} for c, lat, lon in cities],
    }
    for rid, name, bbox, cities in _REGIONS
]

DEFAULT_AREA = "italy"
