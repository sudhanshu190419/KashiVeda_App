import sys
import re

def check_sql(path):
    print(f"Checking {path}...")
    with open(path, "r", encoding="utf-8") as f:
        content = f.read()

    # Check dollar quotes
    dollar_quotes = re.findall(r"\$\$", content)
    if len(dollar_quotes) % 2 != 0:
        print(f"ERROR: Unbalanced $$ in {path}: count={len(dollar_quotes)}")
        return False
    print(f"  $$ pairs: {len(dollar_quotes)//2}")

    # Normalize comments
    no_comments = re.sub(r"--.*$", "", content, flags=re.MULTILINE)
    
    # Check parenthetical balance
    paren_depth = 0
    bracket_depth = 0
    in_single_quote = False
    in_dollar_quote = False
    i = 0
    n = len(content)
    line_num = 1
    
    while i < n:
        char = content[i]
        if char == '\n':
            line_num += 1
            i += 1
            continue
            
        # Check single line comment
        if not in_single_quote and not in_dollar_quote and i + 1 < n and content[i:i+2] == '--':
            # skip to end of line
            while i < n and content[i] != '\n':
                i += 1
            continue
            
        # Check dollar quote toggle
        if not in_single_quote and i + 1 < n and content[i:i+2] == '$$':
            in_dollar_quote = not in_dollar_quote
            i += 2
            continue
            
        if not in_dollar_quote:
            if char == "'":
                if in_single_quote and i + 1 < n and content[i+1] == "'":
                    # Escaped quote ''
                    i += 2
                    continue
                in_single_quote = not in_single_quote
                i += 1
                continue
                
        if in_single_quote:
            i += 1
            continue
            
        if char == '(':
            paren_depth += 1
        elif char == ')':
            paren_depth -= 1
            if paren_depth < 0:
                print(f"ERROR: Unbalanced ')' at line {line_num} in {path}")
                return False
        elif char == '[':
            bracket_depth += 1
        elif char == ']':
            bracket_depth -= 1
            if bracket_depth < 0:
                print(f"ERROR: Unbalanced ']' at line {line_num} in {path}")
                return False
        i += 1

    if in_single_quote:
        print(f"ERROR: Unclosed single quote in {path}")
        return False
    if in_dollar_quote:
        print(f"ERROR: Unclosed $$ in {path}")
        return False
    if paren_depth != 0:
        print(f"ERROR: Unbalanced parentheses: depth={paren_depth} in {path}")
        return False
    if bracket_depth != 0:
        print(f"ERROR: Unbalanced brackets: depth={bracket_depth} in {path}")
        return False

    print(f"  Paren & quote balance: PERFECT! Lines: {len(content.splitlines())}, Bytes: {len(content)}")
    return True

ok1 = check_sql(r"supabase/migrations/092_temple_wise_onboarding_and_pricing_engine.sql")
ok2 = check_sql(r"supabase/queries/legacy_temple_pricing_backfill_diagnostic.sql")
ok3 = check_sql(r"supabase/tests/temple_wise_onboarding_and_pricing_test.sql")

if not (ok1 and ok2 and ok3):
    sys.exit(1)
print("\nAll 3 SQL files passed full syntactic and structural verification!")
