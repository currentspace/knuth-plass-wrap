-- Read the actual glyphs, including the unbroken replacement list of a
-- discretionary. A single replacement can contain several input letters.
local glyph, disc = node.id("glyph"), node.id("disc")
local hlist, glue = node.id("hlist"), node.id("glue")
local function text(head)
  local content = {}
  for n in node.traverse(head) do
    if n.id == glyph then
      local props = node.getproperty(n)
      table.insert(content, (props and props.glyph_info) or utf8.char(n.char))
    elseif n.id == disc and n.replace then
      table.insert(content, text(n.replace))
    elseif n.id == glue then
      table.insert(content, " ")
    elseif n.id == hlist then
      table.insert(content, text(n.head))
    end
  end
  return table.concat(content)
end

results = assert(io.open("lines.tsv", "w"))
luatexbase.add_to_callback("post_linebreak_filter", function(head)
  for line in node.traverse_id(hlist, head) do
    -- Without a parent glue setting, dimensions returns natural advances.
    local natural = node.dimensions(line.head)
    local actual = node.dimensions(line.glue_set, line.glue_sign, line.glue_order, line.head)
    results:write(sample, "\t", natural, "\t", actual, "\t", text(line.head), "\n")
  end
  return head
end, "kp.inspect")
