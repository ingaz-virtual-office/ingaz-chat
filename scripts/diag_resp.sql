select id, status_code, left(content, 400) as body, created from net._http_response order by created desc limit 2
