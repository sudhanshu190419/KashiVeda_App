import re

# In Python, \b matches word boundary.
# In PostgreSQL, \m is (?<=\W|^)(?=\w) and \M is (?<=\w)(?=\W|$)
def pg_regex_match(text):
    # Simulating Postgres \m[1-9][0-9]{5}\M
    pattern = r'(?<![A-Za-z0-9_])[1-9][0-9]{5}(?![A-Za-z0-9_])'
    m = re.search(pattern, text)
    return m.group(0) if m else None

cases = [
    ("B-12 Varanasi, UP 221001", "221001"),
    ("B-12 Varanasi 221001 UP", "221001"),
    ("B-12 Varanasi, 221001, UP", "221001"),
    ("Flat 4, 221005 Assi Ghat Road", "221005"),
    ("012345 Varanasi", None), # invalid: begins with 0
    ("22100 Varanasi", None),  # invalid: 5 digits
    ("2210019 Varanasi", None), # invalid: 7 digits
]

all_passed = True
for text, expected in cases:
    res = pg_regex_match(text)
    print(f"'{text}' => '{res}' (expected '{expected}')")
    if res != expected:
        all_passed = False

print("All regex cases passed:", all_passed)

