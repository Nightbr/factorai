//! Where a path starts in a shell command, and what the shell would read there
//! (specs/05-features.md § F21).
//!
//! **This follows quoting and nothing else.** It runs nothing, looks up no
//! variable and does not know what a command does. It only has to be right about
//! commands as agents write them: a misread one costs a path missed, or one more
//! candidate for F21 to compare against the registered checkouts.

const HOME_VARIABLES: [&[u8]; 2] = [b"$HOME", b"${HOME}"];

/// Linux's `PATH_MAX`. A longer word is a page of quoted text and not a path, and
/// one with many starts in it would be read to its end from each of them.
const LONGEST_PATH: usize = 4096;

/// What the scan is inside of. Each substitution starts its own quoting, so
/// these nest.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Within {
	/// The command line itself, `( )` or `$( )`.
	Command,
	Backticks,
	DoubleQuotes,
}

/// A here-document whose body starts on the next line.
struct Heredoc {
	end_word: Vec<u8>,
	/// `<<-`, which lets tabs stand before the end word.
	indented: bool,
}

/// A path the shell would read, before its words are put together.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PathStart {
	/// Its first byte, which is that of `~` or `$HOME` when it has one.
	pub at: usize,
	/// The first byte of the path's own text: past what stands for the home
	/// directory, and the same as `at` for an absolute path.
	pub text: usize,
	/// The quote that is open at `text`.
	quote: Option<u8>,
}

impl PathStart {
	pub fn is_in_home(&self) -> bool {
		self.text > self.at
	}
}

/// Every place a path starts, in order.
///
/// An absolute path in quotes starts one only next to the quote or a flag's `=`,
/// as in `"/a b"` and `"--git-dir=/a b"`. After a space it is in the middle of a
/// sentence or of a script, where the closing quote is not the end of the path.
///
/// A path in the home directory starts where the shell would expand it:
///
/// - `~` is live only outside every quote, at the start of a word or of an
///   assignment's value (`WT=~/wt`).
/// - `$HOME` and `${HOME}` are live in double quotes too, and the closing quote
///   may come before the `/`, as in `"$HOME"/wt`.
/// - A comment and a here-document's body are text. The body is skipped even when
///   the shell would expand it, because it is a script or a message being written
///   and not a place the agent works in.
///
/// A redirect's `>` is not the start of a word.
pub fn path_starts(command: &str) -> Vec<PathStart> {
	let mut starts = Vec::new();
	let bytes = command.as_bytes();
	let mut nesting = vec![Within::Command];
	let mut heredocs = Vec::new();
	// The byte after the double quote that opened last.
	let mut opened = 0;
	let mut i = 0;
	while i < bytes.len() {
		let within = nesting.last().copied().unwrap_or(Within::Command);
		let quoted = within == Within::DoubleQuotes;
		let rest = &bytes[i..];
		let quote = quoted.then_some(b'"');
		if starts_absolute(bytes, i, quoted.then_some(opened)) {
			starts.push(PathStart { at: i, text: i, quote });
		}
		match bytes[i] {
			b'\\' => i += 2,
			b'$' if rest.starts_with(b"$(") => {
				nesting.push(Within::Command);
				i += 2;
			}
			b'$' => {
				let Some(name) = HOME_VARIABLES.iter().find(|name| rest.starts_with(name)) else {
					i += 1;
					continue;
				};
				// A quote here closes the one we are in, or opens one.
				let next_quote = rest.get(name.len()) == Some(&b'"');
				let text = i + name.len() + usize::from(next_quote);
				if bytes.get(text) == Some(&b'/') && starts_variable(bytes, i) {
					let quote = (quoted != next_quote).then_some(b'"');
					starts.push(PathStart { at: i, text, quote });
				}
				// Not past the quote: it still has to open or close.
				i += name.len();
			}
			b'`' => {
				if within == Within::Backticks {
					nesting.pop();
				} else {
					nesting.push(Within::Backticks);
				}
				i += 1;
			}
			b'"' => {
				if quoted {
					nesting.pop();
				} else {
					nesting.push(Within::DoubleQuotes);
					opened = i + 1;
				}
				i += 1;
			}
			_ if quoted => i += 1,
			b'\'' => {
				let end = after_single_quotes(bytes, i);
				let inside = i + 1..end.min(bytes.len());
				starts.extend(
					inside
						.filter(|at| starts_absolute(bytes, *at, Some(i + 1)))
						.map(|at| PathStart { at, text: at, quote: Some(b'\'') }),
				);
				i = end;
			}
			b'(' => {
				nesting.push(Within::Command);
				i += 1;
			}
			b')' => {
				if within == Within::Command && nesting.len() > 1 {
					nesting.pop();
				}
				i += 1;
			}
			b'#' if starts_word(bytes, i) => {
				i += rest.iter().position(|b| *b == b'\n').unwrap_or(rest.len());
			}
			b'<' if rest.starts_with(b"<<") => {
				let (heredoc, next) = read_heredoc(bytes, i + 2);
				heredocs.extend(heredoc);
				i = next;
			}
			b'\n' => {
				i += 1;
				for heredoc in heredocs.drain(..) {
					i = after_heredoc(bytes, i, &heredoc);
				}
			}
			b'~' => {
				if rest.starts_with(b"~/") && (starts_word(bytes, i) || starts_value(bytes, i)) {
					starts.push(PathStart { at: i, text: i + 1, quote: None });
				}
				i += 1;
			}
			_ => i += 1,
		}
	}
	starts
}

/// The path that starts at `start`, as the shell would read it: to the end of the
/// word, its quotes joined and its escapes removed.
///
/// It stops where the shell would put something else in, at a `$` or a backtick.
/// A line that ends inside quotes stops it too: that is a script or a message.
/// `None` when it is longer than any path.
pub fn read_path(command: &str, start: &PathStart) -> Option<String> {
	let bytes = command.as_bytes();
	let mut quote = start.quote;
	let mut path = Vec::new();
	let mut i = start.text;
	while let Some(&byte) = bytes.get(i) {
		if path.len() > LONGEST_PATH {
			return None;
		}
		let next = bytes.get(i + 1).copied();
		match (quote, byte) {
			(Some(open), _) if byte == open => quote = None,
			(None, b'\'' | b'"') => quote = Some(byte),
			(None, b'\\') | (Some(b'"'), b'\\') if escapes(quote, next) => {
				path.extend(next);
				i += 1;
			}
			(Some(b'"'), b'$' | b'`') | (Some(_), b'\n') => break,
			(None, _) if ends_path(byte) => break,
			_ => path.push(byte),
		}
		i += 1;
	}
	Some(String::from_utf8_lossy(&path).into_owned())
}

/// Does a backslash before `next` stand for `next` alone? In double quotes it
/// does for a few characters only, which is what keeps `"C:\a b"` whole.
fn escapes(quote: Option<u8>, next: Option<u8>) -> bool {
	match quote {
		None => next.is_some_and(|byte| byte != b'\n'),
		Some(_) => matches!(next, Some(b'$' | b'`' | b'"' | b'\\')),
	}
}

/// Is `i` the first byte of an absolute path? `opened` is the first byte inside
/// the quotes around it. The quote before `i` is not enough to go by: it can be an
/// escaped one, as in `bash -c "cd \"/a b\""`.
///
/// A drive path counts in quotes only: outside them its backslashes are escapes to
/// one shell and not to another.
fn starts_absolute(bytes: &[u8], i: usize, opened: Option<usize>) -> bool {
	let Some(opened) = opened else {
		return bytes[i] == b'/' && starts_path(bytes, i);
	};
	(bytes[i] == b'/' || starts_drive_path(&bytes[i..])) && (i == opened || bytes[i - 1] == b'=')
}

pub(super) fn starts_drive_path(bytes: &[u8]) -> bool {
	matches!(bytes, [drive, b':', b'/' | b'\\', ..] if drive.is_ascii_alphabetic())
}

/// Can a `/` at `i` be the start of a path? Only at the start of the command or
/// after a character that separates words: see `command_paths` in `jsonl.rs`.
pub(super) fn starts_path(bytes: &[u8], i: usize) -> bool {
	if i == 0 {
		return true;
	}
	matches!(
		bytes[i - 1],
		b' ' | b'\t'
			| b'\n'
			| b'\r'
			| b'\''
			| b'"'
			| b'`'
			| b'='
			| b','
			| b':'
			| b'('
			| b'{'
			| b'['
	)
}

/// Does a path token end at this byte? Whitespace and the shell metacharacters
/// that cannot appear in a path we would go on to compare.
pub(super) fn ends_path(byte: u8) -> bool {
	matches!(
		byte,
		b' ' | b'\t'
			| b'\n'
			| b'\r'
			| b'\''
			| b'"'
			| b'`'
			| b';'
			| b'|'
			| b'&'
			| b'<'
			| b'>'
			| b'$'
			| b'*'
			| b'?'
			| b'('
			| b')'
			| b'{'
			| b'}'
			| b'['
			| b']'
			| b'!'
			| b'='
			| b'#'
			| b'\\'
	)
}

/// Is `i` the first byte of a word?
fn starts_word(bytes: &[u8], i: usize) -> bool {
	i == 0
		|| matches!(
			bytes[i - 1],
			b' ' | b'\t' | b'\n' | b'\r' | b';' | b'&' | b'|' | b'(' | b')' | b'`'
		)
}

/// Is `i` the first byte after `NAME=`? A `~` is expanded there and not after a
/// flag's `=`: `--git-dir=~/wt` reaches git as it is written.
fn starts_value(bytes: &[u8], i: usize) -> bool {
	let Some(name_end) = i.checked_sub(1).filter(|at| bytes[*at] == b'=') else {
		return false;
	};
	let is_name = |b: &u8| b.is_ascii_alphanumeric() || *b == b'_';
	let length = bytes[..name_end].iter().rev().take_while(|b| is_name(b)).count();
	let start = name_end - length;
	length > 0 && !bytes[start].is_ascii_digit() && starts_word(bytes, start)
}

/// Can a variable at `i` be the start of a path, rather than the middle of one?
fn starts_variable(bytes: &[u8], i: usize) -> bool {
	starts_word(bytes, i) || matches!(bytes[i - 1], b'"' | b'=' | b',' | b':' | b'{' | b'[')
}

/// The byte after the single-quoted string that opens at `i`. Nothing is special
/// inside one, except a backslash in the `$'…'` form.
fn after_single_quotes(bytes: &[u8], i: usize) -> usize {
	let escapes = i > 0 && bytes[i - 1] == b'$';
	let mut at = i + 1;
	while at < bytes.len() && bytes[at] != b'\'' {
		at += if escapes && bytes[at] == b'\\' { 2 } else { 1 };
	}
	at + 1
}

/// Read what follows `<<`, and where the scan goes on. `None` when no end word
/// is there to read, as in a here-string's `<<<`.
fn read_heredoc(bytes: &[u8], mut i: usize) -> (Option<Heredoc>, usize) {
	let indented = bytes.get(i) == Some(&b'-');
	i += usize::from(indented);
	while matches!(bytes.get(i), Some(b' ' | b'\t')) {
		i += 1;
	}
	let mut end_word = Vec::new();
	let mut quote = None;
	while let Some(&byte) = bytes.get(i) {
		match (quote, byte) {
			(Some(open), _) if byte == open => quote = None,
			(None, b'\'' | b'"') => quote = Some(byte),
			(None, b'\\') => {}
			(None, _) if byte.is_ascii_whitespace() || b";&|<>()`".contains(&byte) => break,
			_ => end_word.push(byte),
		}
		i += 1;
	}
	((!end_word.is_empty()).then_some(Heredoc { end_word, indented }), i)
}

/// The start of the line after the end word. **A document that never ends was not
/// one**, so the scan stays at `i`: that is how `$((1 << 2))` hides nothing.
fn after_heredoc(bytes: &[u8], i: usize, heredoc: &Heredoc) -> usize {
	let mut at = i;
	while at < bytes.len() {
		let length = bytes[at..].iter().position(|b| *b == b'\n').unwrap_or(bytes.len() - at);
		let mut line = &bytes[at..at + length];
		line = line.strip_suffix(b"\r").unwrap_or(line);
		while let Some(after_tab) = line.strip_prefix(b"\t").filter(|_| heredoc.indented) {
			line = after_tab;
		}
		at += length + 1;
		if line == heredoc.end_word {
			return at;
		}
	}
	i
}

#[cfg(test)]
mod tests {
	use super::{path_starts, read_path};

	/// The text of each live home expression, with what follows it up to a space.
	fn live(command: &str) -> Vec<&str> {
		path_starts(command)
			.into_iter()
			.filter(|start| start.is_in_home())
			.map(|start| {
				command[start.at..].split([' ', '\n', ';', ')']).next().unwrap_or_default()
			})
			.collect()
	}

	#[test]
	fn every_spelling_of_home_is_live() {
		assert_eq!(live("cd ~/wt"), ["~/wt"]);
		assert_eq!(live("cd $HOME/wt"), ["$HOME/wt"]);
		assert_eq!(live("cd ${HOME}/wt"), ["${HOME}/wt"]);
		assert_eq!(live(r#"cd "$HOME/wt""#), [r#"$HOME/wt""#]);
		assert_eq!(live(r#"cd "${HOME}/wt""#), [r#"${HOME}/wt""#]);
		assert_eq!(live(r#"cd "$HOME"/wt"#), [r#"$HOME"/wt"#]);
		assert_eq!(live(r#"cd $HOME"/wt""#), [r#"$HOME"/wt""#]);
	}

	/// What each quoting does to each spelling. Double quotes stop `~` and not
	/// `$HOME`; everything else here stops both.
	#[test]
	fn a_quoted_or_escaped_home_is_literal() {
		for literal in [
			r#"echo "~/wt""#,
			r#"git commit -m "docs: move ~/wt away""#,
			"echo '~/wt'",
			"echo '$HOME/wt'",
			"echo '${HOME}/wt'",
			"echo '$HOME'/wt",
			r"echo $'it\'s ~/wt'",
			r"echo \~/wt",
			r"echo \$HOME/wt",
			r#"echo "\$HOME/wt""#,
			r"echo \${HOME}/wt",
			r#"echo ~"/wt""#,
			"bash -c 'cd ~/wt && ls'",
		] {
			assert!(live(literal).is_empty(), "{literal}");
		}
	}

	/// `#` and `<<` are text in double quotes, so neither may hide what follows.
	#[test]
	fn double_quotes_open_no_comment_and_no_heredoc() {
		assert_eq!(live(r#"echo "a # b" && cd ~/wt"#), ["~/wt"]);
		assert_eq!(live("echo \"a << EOF\"\ncd ~/wt\nEOF"), ["~/wt"]);
	}

	#[test]
	fn a_quote_that_closes_gives_the_rest_back() {
		assert_eq!(live("echo 'a b' && cd ~/wt"), ["~/wt"]);
		assert_eq!(live(r#"echo "it's" && cd ~/wt"#), ["~/wt"]);
		assert_eq!(live(r"echo it\'s && cd ~/wt"), ["~/wt"]);
		assert_eq!(live(r#"echo "a \" b" && cd ~/wt"#), ["~/wt"]);
	}

	/// A substitution starts its own quoting, inside double quotes too.
	#[test]
	fn a_substitution_is_a_command_of_its_own() {
		assert_eq!(live(r#"cat "$(realpath ~/wt)" '~/no'"#), ["~/wt"]);
		assert_eq!(live(r#"echo "`ls ~/wt`" "~/no""#), ["~/wt`\""]);
		assert_eq!(live("(cd ~/wt; ls)"), ["~/wt"]);
		// The inner `)` and the second backtick close one level and no more.
		assert_eq!(live(r#"echo "$( (ls) ; ls ~/wt)" "a ~/no""#), ["~/wt"]);
		assert_eq!(live(r#"echo "`ls` a ~/no""#), [""; 0]);
	}

	#[test]
	fn only_the_whole_name_at_the_start_of_a_word_is_home() {
		for other in [
			"ls ~",
			"ls $HOME",
			"ls ~user/wt",
			"ls a~/wt",
			"ls ../~/wt",
			"ls $HOMEBREW/wt",
			"ls $HOME_DIR/wt",
			"ls ${HOME:-/x}/wt",
			"ls ${HOMEBREW}/wt",
			"ls $OTHER/wt",
			"ls $$HOME/wt",
			"ls foo$HOME/wt",
			"git --git-dir=~/wt status",
			"echo x >~/wt",
		] {
			assert!(live(other).is_empty(), "{other}");
		}
	}

	#[test]
	fn an_assignment_expands_its_value() {
		assert_eq!(live(r#"WT=~/wt; cd "$WT""#), ["~/wt"]);
		assert_eq!(live(r#"export WT="$HOME/wt""#), [r#"$HOME/wt""#]);
		assert_eq!(live("git --git-dir=$HOME/wt status"), ["$HOME/wt"]);
		assert_eq!(live("PATH=/a:$HOME/wt"), ["$HOME/wt"]);
		assert_eq!(live("ls {$HOME/a,$HOME/b}"), ["$HOME/a,$HOME/b}", "$HOME/b}"]);
		assert_eq!(live("a=[$HOME/wt]"), ["$HOME/wt]"]);
	}

	#[test]
	fn a_comment_is_skipped_apostrophe_and_all() {
		assert_eq!(live("# don't use ~/no\ncd ~/wt"), ["~/wt"]);
		assert_eq!(live("ls # it's ~/no\ncd ~/wt"), ["~/wt"]);
		// Not at the start of a word, so not a comment.
		assert_eq!(live("echo a#b ~/wt"), ["~/wt"]);
		assert_eq!(live("echo ${#x} ~/wt"), ["~/wt"]);
	}

	/// The shape most commands naming home have: a pull request body, whose
	/// apostrophes would otherwise flip the quoting of all that follows.
	#[test]
	fn a_heredoc_body_is_literal_and_ends_at_its_word() {
		let pr = "gh pr create --body \"$(cat <<'EOF'\nDon't look in ~/no or $HOME/no\nEOF\n)\" && cd ~/wt";
		assert_eq!(live(pr), ["~/wt"]);
		assert_eq!(live("cat <<EOF > ~/wt/a\n$HOME/no\nEOF\nls ~/wt"), ["~/wt/a", "~/wt"]);
		assert_eq!(live("cat <<-\"EOF\"\n\tit's ~/no\n\tEOF\ncd ~/wt"), ["~/wt"]);
		assert_eq!(live("cat <<A - <<B\n~/no\nA\n~/no\nB\ncd ~/wt"), ["~/wt"]);
		assert_eq!(live("cat <<\\EOF\nit's ~/no\nEOF\ncd ~/wt"), ["~/wt"]);
		assert_eq!(live("cat <<EOF\r\nit's ~/no\r\nEOF\r\ncd ~/wt"), ["~/wt"]);
	}

	/// `<<` that opens no document: a here-string, a shift, a missing end word.
	#[test]
	fn a_heredoc_without_its_end_hides_nothing() {
		assert_eq!(live("cat <<<x\ncd ~/wt"), ["~/wt"]);
		assert_eq!(live("echo $((1 << 2))\ncd ~/wt"), ["~/wt"]);
		assert_eq!(live("cat <<EOF\ncd ~/wt"), ["~/wt"]);
	}

	/// The first path of a command, as the shell reads it.
	fn first(command: &str) -> String {
		path_starts(command).first().and_then(|start| read_path(command, start)).unwrap_or_default()
	}

	#[test]
	fn a_word_is_joined_across_its_quotes() {
		assert_eq!(first(r#"cd "/a b"'/c d'/e\ f g"#), "/a b/c d/e f");
		assert_eq!(first(r#"cd "/a \"b\" \$c""#), r#"/a "b" $c"#);
		assert_eq!(first(r#"cd "C:\a b\c""#), r"C:\a b\c");
		assert_eq!(first(r"cd 'C:\a b\c'"), r"C:\a b\c");
		assert_eq!(first(r#"cd "/a (b) & c;""#), "/a (b) & c;");
	}

	#[test]
	fn a_word_stops_at_what_is_not_its_own_text() {
		assert_eq!(first(r#"cd "/a b/$X/c""#), "/a b/");
		assert_eq!(first(r#"cd "/a b/`x`""#), "/a b/");
		assert_eq!(first("cd \"/a b\n/c\""), "/a b");
		assert_eq!(first("cd '/a b\n/c'"), "/a b");
		assert_eq!(first("cd /a\\\n/c"), "/a");
		assert_eq!(first("cd /a b"), "/a");
		assert_eq!(first(r"cd /a\ b;ls"), "/a b");
	}

	#[test]
	fn a_command_that_stops_half_way_does_not_panic() {
		for cut in [
			"'~/a", "\"~/a", "cat <<", "cat <<'", "~/", "$HOME", "${HOME", "\\", "é~/ü '",
			"\"/é ü", "/a\\", "\"/a\\", "'/a b", "$'", "$(",
		] {
			live(cut);
			first(cut);
		}
	}
}
