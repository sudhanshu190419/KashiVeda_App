import re
import sys

sql_path = 'supabase/migrations/063_improve_pandit_discovery_and_geolocation.sql'

with open(sql_path, 'r', encoding='utf-8') as f:
    sql = f.read()

print(f"Total SQL length: {len(sql)} characters, {len(sql.splitlines())} lines")

def strip_comments_and_strings(text):
    # Strip line comments
    text = re.sub(r'--.*$', '', text, flags=re.MULTILINE)
    # Strip block comments
    text = re.sub(r'/\*.*?\*/', '', text, flags=re.DOTALL)
    # Strip single-quoted string literals
    text = re.sub(r"'(''|[^'])*'", "''", text)
    return text

def strip_comments(text):
    text = re.sub(r'--.*$', '', text, flags=re.MULTILINE)
    text = re.sub(r'/\*.*?\*/', '', text, flags=re.DOTALL)
    return text

# 1. Check Parenthesis & Bracket Balance on clean code
clean_code = strip_comments_and_strings(sql)

paren_count = 0
bracket_count = 0
for idx, ch in enumerate(clean_code):
    if ch == '(': paren_count += 1
    elif ch == ')': paren_count -= 1
    elif ch == '[': bracket_count += 1
    elif ch == ']': bracket_count -= 1
    if paren_count < 0:
        print(f"ERROR: Unmatched closing parenthesis around char {idx}: {clean_code[max(0, idx-40):idx+40]}")
        sys.exit(1)
    if bracket_count < 0:
        print(f"ERROR: Unmatched closing bracket around char {idx}: {clean_code[max(0, idx-40):idx+40]}")
        sys.exit(1)

print(f"Parenthesis balance: {paren_count}")
print(f"Bracket balance: {bracket_count}")
assert paren_count == 0, f"Parentheses unbalanced: {paren_count}"
assert bracket_count == 0, f"Brackets unbalanced: {bracket_count}"

# 2. Check PL/pgSQL Function Bodies
functions = re.findall(r'CREATE OR REPLACE FUNCTION (public\.\w+)\s*\((.*?)\).*?AS \$\$(.*?)\$\$;', sql, re.DOTALL)
print(f"\nFound {len(functions)} PL/pgSQL functions:")

for fn_name, fn_args, fn_body in functions:
    clean_body = strip_comments(fn_body)
    print(f"\n--- Function: {fn_name} ---")
    
    # Check IF / END IF balance
    ifs = len(re.findall(r'\bIF\s+', clean_body, re.IGNORECASE))
    end_ifs = len(re.findall(r'\bEND\s+IF\s*;', clean_body, re.IGNORECASE))
    print(f"  Statement IF count: {ifs}, END IF count: {end_ifs}")
    assert ifs == end_ifs, f"Mismatched IF ({ifs}) and END IF ({end_ifs}) in {fn_name}"
    
    # Check LOOP / END LOOP balance
    loops = len(re.findall(r'(?<!END\s)\bLOOP\b', clean_body, re.IGNORECASE))
    end_loops = len(re.findall(r'\bEND\s+LOOP\s*;', clean_body, re.IGNORECASE))
    print(f"  LOOP count: {loops}, END LOOP count: {end_loops}")
    assert loops == end_loops, f"Mismatched LOOP ({loops}) and END LOOP ({end_loops}) in {fn_name}"

    # Check BEGIN / END blocks (sub-blocks with exception handlers)
    sub_begins = len(re.findall(r'\bBEGIN\b', clean_body, re.IGNORECASE)) - 1 # minus 1 for main function body
    
    # Check CASE / END balance
    cases = len(re.findall(r'\bCASE\b', clean_body, re.IGNORECASE))
    ends = len(re.findall(r'\bEND\b', clean_body, re.IGNORECASE))
    # Total ENDs = cases + end_ifs + end_loops + sub_begins + 1 (function final END)
    expected_ends = cases + end_ifs + end_loops + sub_begins + 1
    print(f"  CASE: {cases}, Sub-BEGINs: {sub_begins}, Expected ENDs: {expected_ends}, Actual ENDs: {ends}")
    assert ends == expected_ends, f"Mismatched block ends in {fn_name}: got {ends}, expected {expected_ends}"

# 3. Check approve_pandit_application specifics
print("\n--- Validating approve_pandit_application ---")
clean_sql = strip_comments(sql)
assert "min(psa.id)" not in clean_sql.lower(), "ERROR: Found obsolete min(psa.id)!"
assert "(array_agg(psa.id order by psa.created_at))[1]" in clean_sql.lower(), "ERROR: Missing array_agg fallback!"

# 4. Check get_customer_pandits specifics
print("\n--- Validating get_customer_pandits ---")
assert "raw.distance_km" in clean_sql, "ERROR: Missing raw.distance_km reference!"
assert "then distance_km" not in clean_sql, "ERROR: Found illegal raw output alias 'THEN distance_km'!"

print("\nALL SQL DEEP INVARIANT CHECKS PASSED!")
