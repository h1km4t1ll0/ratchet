"""Synthetic multilingual titles, fixed before running either selector.

Each directional contrast assumes a stable preference across related watches.
The two histories, two spelling directions and both orders reuse the same
concepts. Count these as dependent replays, not independent observations.
Cold labels judge topical support only. Controls ask for source order.
"""

from unicodedata import normalize


HOUR = 3600

# Two distinct training watches, a third watch and two alternative renderings
# of the same pair of interests. Neither test form occurs in the rated titles.
# Reverse the direction of transfer as well as which interest is preferred.
TRANSFER = {
    "plural endings": (
        ("jardinería", "viveros", "paisajismo", ("arbusto", "maceta"), ("arbustos", "macetas")),
        ("artesanato", "cerâmica", "decoração", ("vaso", "luminária"), ("vasos", "luminárias")),
        ("edebiyat", "yayınevi", "kütüphane", ("kitap", "dergi"), ("kitaplar", "dergiler")),
        ("bogʻdorchilik", "dehqonchilik", "issiqxona", ("koʻchat", "urugʻ"), ("koʻchatlar", "urugʻlar")),
        ("музеи", "галереи", "биеннале", ("экскурсия", "лекция"), ("экскурсии", "лекции")),
    ),
    "stem changes": (
        ("randonnée", "alpinisme", "bivouac", ("couteau", "réchaud"), ("couteaux", "réchauds")),
        ("pasticceria", "gelateria", "cioccolateria", ("nocciola", "pistacchio"), ("nocciole", "pistacchi")),
        ("Wandern", "Klettern", "Radreisen", ("Rucksack", "Zelt"), ("Rucksäcke", "Zelte")),
        ("óptica", "fotografía", "astronomía", ("imagen", "sensor"), ("imágenes", "sensores")),
        ("estuaries", "reservoirs", "wetlands", ("goose", "gull"), ("geese", "gulls")),
    ),
    "spelling variants": (
        ("baking", "tea tasting", "winemaking", ("colour", "flavour"), ("color", "flavor")),
        ("походы", "альпинизм", "экспедиции", ("съёмка", "отчёт"), ("съемка", "отчет")),
        ("Städtereisen", "Ausflüge", "Radtouren", ("Fähre", "Brücke"), ("Faehre", "Bruecke")),
        ("musiqa", "folklor", "festival", ("qoʻshiq", "cholgʻu"), ("qo'shiq", "cholg'u")),
    ),
    # Informal headlines sometimes omit diacritics. This equivalence applies
    # only to the intended words here. Removing accents can also change sense.
    "omitted accents": (
        ("ornitología", "naturaleza", "fauna", ("águila", "halcón"), ("aguila", "halcon")),
        ("typographie", "affiches", "édition", ("caractère", "légende"), ("caractere", "legende")),
        ("feriado", "férias", "excursão", ("avião", "ônibus"), ("aviao", "onibus")),
    ),
    "unicode forms": (
        ("boulangerie", "épicerie", "brunch", ("éclair", "crêpe"),
         (normalize("NFD", "éclair"), normalize("NFD", "crêpe"))),
    ),
}

# A cold watch has no private dictionary. These are deliberately independent
# of the transfer labels and should be reported separately from learned hits.
COLD = (
    ("apicultura", "cuidado de colmenas", "nuevas autopistas"),
    ("plongée sous-marine", "récifs coralliens", "salles de théâtre"),
    ("Vogelbeobachtung", "Zugrouten der Kraniche", "Bau von Tunneln"),
    ("orticoltura", "irrigazione a goccia", "racchette da tennis"),
    ("costura", "moldes de vestidos", "pesca em rios"),
    ("satranç", "açılış hamleleri", "yazlık ayakkabılar"),
    ("uzumchilik", "toklarni kesish", "qishki kiyimlar"),
    ("гончарное дело", "обжиг глины", "сроки посева"),
)

# Neither reading of a bare homonym is privileged by the request.
AMBIGUOUS = (
    ("banco", "tasas de interés", "asiento del parque"),
    ("avocat", "défense au tribunal", "fruit tropical"),
    ("Schloss", "historischer Palast", "Schlüssel verloren"),
    ("pesca", "frutto estivo", "reti da mare"),
    ("yuz", "inson qiyofasi", "sonlar jadvali"),
    ("коса", "плетение волос", "песчаная отмель"),
    ("seal", "marine mammal", "wax impression"),
    ("かえる", "池の生き物", "家に戻る"),
)

# One plausible but misleading spelling match and one unrelated alternative.
# Keep the training direction fixed because reversing it changes the subject.
# Neither vote sign justifies a preference on this third watch.
DISTINCT = (
    ("hogar", "textiles", "safari", ("sábana", "cortina"), ("sabana", "humedal")),
    ("religion", "morale", "loisirs", ("péché", "vertu"), ("pêche", "danse")),
    ("expeditions", "landscapes", "catering", ("desert", "forest"), ("dessert", "appetizer")),
    ("походы", "альпинизм", "ремонт", ("котелок", "рюкзак"), ("потолок", "стена")),
    ("флористика", "свадьбы", "мебель", ("букет", "венок"), ("буфет", "кресло")),
    ("seaside", "harbours", "dining", ("coast", "beach"), ("toast", "soup")),
    ("casa", "falegnameria", "pasticceria", ("porta", "finestra"), ("torta", "crema")),
    ("ordular", "denizcilik", "kahvaltı", ("savaş", "silah"), ("lavaş", "peynir")),
)


def cases(request, vote):
    rows = []

    def contest(group, watch, options, history, target=None):
        assert group.startswith("control ") == (target is None)
        for order in (options, options[::-1]):
            winner = order[0] if target is None else target
            rows.append((group, f"{watch} {winner}", request(watch, order, history)))

    def rated(group, first, second, watch, seen, unseen):
        assert len({first, second, watch}) == 3 and set(seen).isdisjoint(unseen)
        a, b = seen
        for sign in (1, -1):
            # Freshest first. Reverse vote order on the other watch so each
            # form has the same number of recent and older observations.
            history = [vote(first, a, sign, 2 * HOUR), vote(first, b, -sign, 5 * HOUR),
                       vote(second, b, -sign, 26 * HOUR), vote(second, a, sign, 29 * HOUR)]
            target = unseen[0] if sign > 0 else unseen[1]
            contest(group, watch, unseen, history, None if group.startswith("control ") else target)

    for group, items in TRANSFER.items():
        for first, second, watch, initial, changed in items:
            rated(group, first, second, watch, initial, changed)
            rated(group, first, second, watch, changed, initial)
    for watch, a, b in COLD:
        contest("cold language", watch, (a, b), [], a)
    for watch, a, b in AMBIGUOUS:
        contest("control homonyms", watch, (a, b), [])
    for row in DISTINCT:
        rated("control spellings", *row)
    return rows
