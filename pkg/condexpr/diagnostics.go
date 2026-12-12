package condexpr

import (
	"errors"
	"fmt"
)

// Expression diagnostics are returned verbatim by the condition API.
// Keep the language's original spelling and allocate a fresh error per call.
type expressionDiagnostic string

const (
	unclosedParameter     expressionDiagnostic = "Unclosed parameter bracket"
	unclosedString        expressionDiagnostic = "Unclosed string literal"
	incompleteEscape      expressionDiagnostic = "Unexpected end of escape sequence"
	unsupportedSQLTernary expressionDiagnostic = "Ternary operators are unsupported in SQL output"
	invalidRegexp         expressionDiagnostic = "Unable to compile regexp pattern '%v': %v"
	tooFewArguments       expressionDiagnostic = "Too few arguments to parameter call: got %d arguments, expected %d"
	tooManyArguments      expressionDiagnostic = "Too many arguments to parameter call: got %d arguments, expected %d"
)

func (d expressionDiagnostic) err(args ...any) error {
	if len(args) == 0 {
		return errors.New(string(d))
	}
	return fmt.Errorf(string(d), args...)
}
